/*
 * Hitungan KPR: port baris demi baris dari Cicilan.swift di aplikasi Rentang, supaya halaman ini memberi angka yang
 * sama dengan aplikasinya.
 * Anuitas pada bunga fix untuk seluruh tenor; sisa pokok setelah masa fix; anuitas baru atas sisa itu pada bunga
 * floating untuk bulan yang tersisa. Floating = BI-Rate + selisih (rendah, tengah, tinggi) dari rates.json.
 */
(function (root) {
  'use strict';

  function anuitas(pokok, bungaTahunanPct, bulan) {
    if (!(bulan > 0)) return pokok;
    var r = bungaTahunanPct / 100 / 12;
    if (Math.abs(r) < 1e-12) return pokok / bulan;
    return (pokok * r) / (1 - Math.pow(1 + r, -bulan));
  }

  function sisaPokok(pokok, bungaTahunanPct, bulanTotal, sudahDibayar) {
    var r = bungaTahunanPct / 100 / 12;
    var pmt = anuitas(pokok, bungaTahunanPct, bulanTotal);
    if (Math.abs(r) < 1e-12) return pokok - pmt * sudahDibayar;
    var g = Math.pow(1 + r, sudahDibayar);
    return pokok * g - (pmt * (g - 1)) / r;
  }

  /**
   * k: { hargaRumah, dpPersen, tenorTahun, bungaFixPct, tahunFix, floatingSendiriPct (null = dari BI-Rate) }
   * selisih: { low, high } di atas BI-Rate; bphtb: { rate, npoptkpMin }.
   */
  function hitung(k, biRatePct, selisih, bphtb) {
    var pinjaman = k.hargaRumah * (1 - k.dpPersen / 100);
    var n = Math.max(12, Math.trunc(k.tenorTahun) * 12);
    var m1 = Math.min(Math.max(0, Math.trunc(k.tahunFix)) * 12, n);
    var p1 = anuitas(pinjaman, k.bungaFixPct, n);
    var sisa = sisaPokok(pinjaman, k.bungaFixPct, n, m1);
    var bunga;
    if (k.floatingSendiriPct !== null && k.floatingSendiriPct !== undefined) {
      var s = k.floatingSendiriPct;
      bunga = [s, s, s];
    } else {
      bunga = [biRatePct + selisih.low, biRatePct + (selisih.low + selisih.high) / 2, biRatePct + selisih.high];
    }
    // Fix sepanjang tenor: tidak ada masa floating, cicilan "floating" sama dengan cicilan fix.
    var p2 = m1 >= n ? [p1, p1, p1] : bunga.map(function (b) { return anuitas(sisa, b, n - m1); });
    // Fix 0: floating sejak bulan pertama, angka utama = floating tengah.
    var cicilanAwal = m1 === 0 ? p2[1] : p1;
    var total = p1 * m1 + p2[1] * (n - m1);
    var pajak = Math.max(0, k.hargaRumah - bphtb.npoptkpMin) * bphtb.rate;
    var tahunN = Math.floor(n / 12);
    var sisaPerTahun = [];
    for (var th = 0; th <= tahunN; th++) {
      var bulan = th * 12;
      if (bulan <= m1) sisaPerTahun.push(Math.max(0, sisaPokok(pinjaman, k.bungaFixPct, n, bulan)));
      else sisaPerTahun.push(Math.max(0, sisaPokok(sisa, bunga[1], n - m1, bulan - m1)));
    }
    var tanpaLonjakan = m1 === 0 || m1 >= n;
    return {
      pinjaman: pinjaman,
      uangMuka: (k.hargaRumah * k.dpPersen) / 100,
      cicilanFix: cicilanAwal,
      sisaSetelahFix: sisa,
      cicilanFloating: p2,
      bungaFloating: bunga,
      totalDibayarTengah: total,
      totalBungaTengah: Math.max(0, total - pinjaman),
      bphtb: pajak,
      tahunFix: m1 / 12,
      sisaPerTahun: sisaPerTahun,
      tanpaLonjakan: tanpaLonjakan,
      kenaikanTengah: tanpaLonjakan ? 0 : p2[1] - cicilanAwal,
    };
  }

  var api = { anuitas: anuitas, sisaPokok: sisaPokok, hitung: hitung };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KprMath = api;
})(this);
