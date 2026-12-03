// Instrumen berbasis sampel (piano, biola). Sampel dimuat sekali, didekode, lalu dipakai ulang di semua konteks audio.
// Nada di antara dua sampel dibuat dengan mengubah kecepatan putar sampel terdekat.
let pemuat = async (url) => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`Gagal memuat ${url} (${r.status})`)
  return r.arrayBuffer()
}
const BASIS = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || '/'
let awalan = BASIS.endsWith('/') ? BASIS : `${BASIS}/`

// Untuk pengujian atau hosting khusus
export const setPemuat = (fn) => {
  pemuat = fn
}
export const setAlamatSampel = (a) => {
  awalan = a.endsWith('/') ? a : `${a}/`
}

const pendengar = new Set()
export const berlangganan = (fn) => {
  pendengar.add(fn)
  return () => pendengar.delete(fn)
}
const umumkan = () => pendengar.forEach((f) => f())

function buatPenerjemah() {
  const C = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext
  return new C(2, 1, 44100)
}

const kurvaNaik = Float32Array.from({ length: 32 }, (_, i) => Math.sin((Math.PI / 2) * (i / 31)))
const kurvaTurun = Float32Array.from({ length: 32 }, (_, i) => Math.cos((Math.PI / 2) * (i / 31)))

// opsi: id, nama, folder, nada (daftar nomor MIDI yang punya sampel), gain, rilis, serang,
//       kecerahan [pelan, keras] (Hz, filter lowpass menurut kerasnya not), loop {mulai, akhir, silang} (detik pada sampel),
//       penalaan { nomorNada: cent } = penyimpangan nada sampel dari nada standar (A4 = 440 Hz), diukur dari berkasnya,
//       lalu dikoreksi saat diputar, dan cadangan (suara pengganti bila sampel belum atau gagal dimuat)
export function buatInstrumenSampel({
  id, nama, folder, nada, gain = 4, rilis = 0.25, serang = 0.003, kecerahan = [3000, 15000], loop = null, penalaan = {}, cadangan,
}) {
  const buffers = new Map()
  let janji = null
  const instrumen = {
    id, nama, jenis: 'sampel', keadaan: 'belum', galat: null,
    siapkan() {
      if (instrumen.keadaan === 'siap') return Promise.resolve()
      if (!janji) {
        instrumen.keadaan = 'memuat'
        umumkan()
        const penerjemah = buatPenerjemah()
        janji = Promise.all(
          nada.map(async (n) => {
            const bytes = await pemuat(`${awalan}sampel/${folder}/${n}.mp3`)
            buffers.set(n, await penerjemah.decodeAudioData(bytes))
          }),
        )
          .then(() => {
            instrumen.keadaan = 'siap'
            instrumen.galat = null
            umumkan()
          })
          .catch((e) => {
            instrumen.keadaan = 'gagal'
            instrumen.galat = e
            janji = null
            umumkan()
            throw e
          })
      }
      return janji
    },
    main(ctx, tujuan, o) {
      if (instrumen.keadaan !== 'siap') {
        cadangan(ctx, tujuan, o)
        return
      }
      const { n, mulai, vel } = o
      const akhir = mulai + Math.max(0.05, o.dur)
      // sampel terdekat; bila seri, pakai yang di bawah agar tidak terdengar terlalu "cempreng"
      let akar = nada[0]
      for (const x of nada) if (Math.abs(x - n) < Math.abs(akar - n) || (Math.abs(x - n) === Math.abs(akar - n) && x < akar)) akar = x
      const buf = buffers.get(akar)
      const laju = 2 ** ((n - akar) / 12 - (penalaan[akar] ?? 0) / 1200)
      const level = gain * (0.25 + 0.75 * vel)
      const saring = ctx.createBiquadFilter()
      saring.type = 'lowpass'
      saring.frequency.value = Math.min(18000, kecerahan[0] + (kecerahan[1] - kecerahan[0]) * vel * vel)
      saring.Q.value = 0.5
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, mulai)
      g.gain.linearRampToValueAtTime(level, mulai + serang)
      g.gain.setValueAtTime(level, Math.max(akhir, mulai + serang + 0.001))
      g.gain.setTargetAtTime(0.0001, Math.max(akhir, mulai + serang + 0.001), rilis / 3)
      saring.connect(g)
      g.connect(tujuan)
      const berhenti = akhir + rilis * 1.6
      const panjangPutar = buf.duration / laju

      if (!loop || berhenti - mulai <= panjangPutar - 0.05) {
        const s = ctx.createBufferSource()
        s.buffer = buf
        s.playbackRate.value = laju
        s.connect(saring)
        s.start(mulai)
        s.stop(berhenti)
        return
      }
      // Not panjang: ulang bagian tengah sampel dengan peralihan silang (crossfade) agar tidak terdengar patah
      const cs = loop.silang / laju
      let t = mulai
      for (let k = 0; t < berhenti; k += 1) {
        const posAwal = k === 0 ? 0 : loop.mulai - loop.silang
        const durSeg = (loop.akhir - posAwal) / laju
        const s = ctx.createBufferSource()
        s.buffer = buf
        s.playbackRate.value = laju
        const gs = ctx.createGain()
        s.connect(gs)
        gs.connect(saring)
        if (k > 0) gs.gain.setValueCurveAtTime(kurvaNaik, t, cs)
        gs.gain.setValueCurveAtTime(kurvaTurun, t + durSeg - cs, cs)
        s.start(t, posAwal)
        s.stop(t + durSeg + 0.01)
        t += durSeg - cs
      }
    },
  }
  return instrumen
}
