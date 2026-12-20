export const CURRENT_APP_VERSION = '2.3.0';
export const LAST_SEEN_VERSION_KEY = 'last_seen_version';

export interface ChangelogEntry {
  version: string;
  title: string;
  summary: string;
  highlights: string[];
  isLatest?: boolean;
}

export const CHANGELOG_DATA: ChangelogEntry[] = [
  {
    version: '2.3.0',
    title: 'v2.3.0 (Terbaru) — Pembaruan Otomatis Tanpa Tombol Muat Ulang',
    isLatest: true,
    summary:
      'Saat versi baru aplikasi tersedia, aplikasi kini memperbarui dirinya sendiri secara diam-diam tanpa menampilkan tombol "Muat Ulang". Pembaruan hanya dijalankan saat tidak ada unggahan atau evaluasi video yang sedang berjalan, lalu diterapkan otomatis begitu semua proses selesai.',
    highlights: [
      'Pemberitahuan "Versi baru tersedia — Muat Ulang" dihapus; pembaruan berjalan otomatis di latar belakang.',
      'Jika evaluasi atau unggahan video sedang berjalan, pembaruan ditunda sampai proses selesai agar hasil tidak terganggu.',
      'Pengaman sesi mencegah halaman memuat ulang berulang kali untuk pembaruan yang sama.',
      'Cara pakai dan tampilan lainnya tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.2.0',
    title: 'v2.2.0 — Gemini Helium Jadi Pilihan Utama di Daftar Model',
    isLatest: false,
    summary:
      'Sekarang Bapak/Ibu bisa memilih Gemini Helium langsung dari daftar Model AI Penilai di halaman awal. Pilihan ini berada di urutan paling atas, diberi tanda Rekomendasi, dan langsung terpilih saat aplikasi dibuka untuk pertama kali. Pilihan model lainnya tetap ada dan cara pakainya tidak berubah.',
    highlights: [
      'Pilihan "Gemini Helium" kini muncul paling atas di daftar Model AI Penilai dan menjadi pilihan utama saat aplikasi dibuka.',
      'Pilihan ini diberi tanda "Rekomendasi" agar lebih mudah dikenali.',
      'Pilihan Auto (Direkomendasikan), Gemini 4 Hydrogen, Gemini 4 Hydrogen (Cepat), Gemini 3.8 Flash, dan Gemini 3.6 Flash tetap tersedia seperti sebelumnya.',
      'Tampilan, tombol, dan cara pakai aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.1.0',
    title: 'v2.1.0 — Pemeriksaan Lebih Cepat, Suara Lebih Jelas, dan Sinkron HP Android',
    isLatest: false,
    summary:
      'Pembaruan ini membuat pemeriksaan video berjalan lebih cepat karena beberapa bagian diperiksa bersamaan. Suara petugas dan nasabah disaring lebih halus, lalu diubah menjadi tulisan dengan kualitas yang lebih jelas. Di HP Android, kode QR untuk menyamakan data kini langsung tersambung tanpa perlu menutup aplikasi dulu.',
    highlights: [
      'Beberapa bagian pemeriksaan kini berjalan bersamaan, jadi hasil lebih cepat muncul tanpa perlu menunggu satu per satu.',
      'Suara yang terlalu keras atau berisik kini disaring lebih halus, sehingga kata yang benar-benar diucapkan lebih mudah dikenali.',
      'Saat suara diubah menjadi tulisan, kualitasnya tetap dijaga agar kata dan angka penting tidak mudah tertukar walau videonya panjang.',
      'Di HP Android, memindai kode QR kini langsung menyamakan data dengan laptop, termasuk saat aplikasi sedang terbuka di latar belakang.',
      'Semua tombol, isian, dan cara pakai aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.19',
    title: 'v2.0.19 — Sinkron QR Langsung Jalan di Aplikasi Android',
    isLatest: false,
    summary:
      'Sekarang memindai kode QR sinkron di aplikasi Android langsung menghubungkan HP dan laptop, termasuk saat aplikasi sedang terbuka di latar belakang. Tautan sinkron juga tidak lagi terpotong oleh aplikasi Android.',
    highlights: [
      'Memindai QR atau membuka link sinkron saat aplikasi Android sudah terbuka kini langsung mengambil data terbaru tanpa perlu menutup aplikasi.',
      'Link sinkron memakai format alamat yang aman dibuka di aplikasi Android, jadi kode tidak hilang.',
      'Cara pakai lainnya tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.18',
    title: 'v2.0.18 — Perbaikan Tautan Aplikasi Android',
    isLatest: false,
    summary:
      'Tautan verifikasi aplikasi Android (assetlinks.json) kini disajikan langsung sebagai berkas statis, sehingga tidak lagi gagal dibuka saat aplikasi Android memeriksa keaslian domain.',
    highlights: [
      'Berkas /.well-known/assetlinks.json sekarang tersedia dan bisa dibaca oleh sistem Android tanpa error.',
      'Header Content-Type dan Cache-Control untuk berkas tersebut sudah diatur dengan benar.',
    ],
  },
  {
    version: '2.0.17',
    title: 'v2.0.17 — Pemberitahuan Sinkron di Layar Utama',
    isLatest: false,
    summary:
      'Saat menghubungkan HP dan laptop lewat kode QR atau link sinkron, kini muncul pemberitahuan di bagian atas layar utama. Jadi Bapak/Ibu langsung tahu prosesnya sedang berjalan, berhasil, atau gagal tanpa perlu membuka Pengaturan. Koneksi sinkron juga tetap dilanjutkan setelah aplikasi diperbarui.',
    highlights: [
      'Pemberitahuan sinkron tampil di bagian atas layar utama dan bisa ditutup kapan saja.',
      'Saat berhasil, pemberitahuan hilang sendiri setelah 5 detik; bila QR kedaluwarsa atau tidak valid, muncul pesan yang jelas.',
      'Kunci Google, Groq, dan Deepgram langsung diperbarui di layar begitu data sinkron masuk.',
    ],
  },
  {
    version: '2.0.16',
    title: 'v2.0.16 — Kode QR Sinkron Berlaku 5 Menit',
    isLatest: false,
    summary:
      'Kode QR untuk menghubungkan HP dan laptop sekarang muncul sebagai pop-up khusus dan hanya berlaku 5 menit, supaya tidak disalahgunakan orang lain. Kartu sinkron di Pengaturan jadi lebih ringkas, dan pop-up tertutup sendiri begitu perangkat lain berhasil terhubung.',
    highlights: [
      'Saat membuat kode sinkron baru atau menekan "Tampilkan QR / Kode", muncul pop-up berisi QR, kode sinkron, dan tombol Salin Kode / Salin Link Sinkron.',
      'QR dan link di pop-up hanya berlaku 5 menit, lengkap dengan hitung mundur di layar. Setelah habis, QR langsung disembunyikan dan tersedia tombol "Buat Ulang QR".',
      'Begitu HP atau laptop lain berhasil terhubung, pop-up menampilkan "Perangkat lain terdeteksi! Menyambungkan..." sebentar, lalu tertutup sendiri.',
      'Di Pengaturan, kartu sinkron saat sudah terhubung kini hanya menampilkan status, waktu sinkron terakhir, serta tombol "Tampilkan QR / Kode", "Sinkronkan Sekarang", dan "Putuskan Sinkron".',
      'Link atau QR yang sudah lewat 5 menit tidak bisa dipakai lagi — aplikasi akan memberi tahu bahwa QR sudah kedaluwarsa. Semua cara pakai lainnya tetap sama.',
    ],
  },
  {
    version: '2.0.15',
    title: 'v2.0.15 — Data Otomatis Sama di HP dan Laptop',
    isLatest: false,
    summary:
      'Pembaruan ini menambah satu tombol ajaib di menu Pengaturan: Sinkron Otomatis HP & Laptop. Sekali hubungkan, kunci Google, catatan auditor, riwayat pemeriksaan, dan ingatan belajar aplikasi akan sama sendiri di HP dan laptop. Tidak perlu salin-tempel lagi setiap pindah perangkat.',
    highlights: [
      'Di menu Pengaturan ada kartu baru "Sinkron Otomatis HP & Laptop". Pilih "Buat Kode Sinkron Baru" di perangkat pertama, lalu masukkan kode itu di perangkat kedua dan tekan "Hubungkan".',
      'Kalau lebih suka cara cepat, tekan "Salin Link Sinkron" atau pindai kode QR yang muncul dengan kamera HP. HP langsung terhubung dan datanya ikut sama.',
      'Setiap ada perubahan pada kunci Google, catatan auditor, riwayat pemeriksaan, atau daftar kata khusus, data dikirim sendiri ke perangkat lain dalam hitungan detik. Bapak/Ibu tidak perlu menekan tombol apa pun.',
      'Data yang dikirim disamarkan lebih dulu, jadi hanya perangkat yang memakai kode sinkron sama yang bisa membukanya. Kode sinkron seperti kunci rumah — jangan dibagikan ke orang lain.',
      'Ada tombol "Sinkronkan Sekarang" untuk memaksa data langsung sama, dan "Putuskan Sinkron" bila ingin berhenti. Data yang sudah ada di perangkat tetap utuh.',
      'Semua tombol, isian, dan cara pakai aplikasi lainnya tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.14',
    title: 'v2.0.14 — Suara Keras Tidak Lagi Pecah',
    isLatest: false,
    summary:
      'Pembaruan kecil ini membuat suara yang tiba-tiba keras, seperti batuk, ketukan meja, atau nada bicara yang meninggi, kini diredam dengan halus. Suara keras tidak lagi pecah atau berdenging, tetapi tetap terdengar jelas dan wajar, sehingga pemeriksaan suara jadi lebih nyaman didengar dan hasilnya tetap akurat.',
    highlights: [
      'Suara yang tiba-tiba keras sekarang diredam dengan lembut, bukan dipotong mendadak, jadi tidak ada bunyi pecah atau berdenging.',
      'Perubahan peredamnya bertahap dan halus, sehingga suara biasa tetap terdengar sama seperti sebelumnya dan tidak ada suara yang tiba-tiba melonjak atau menghilang.',
      'Puncak suara paling keras tetap aman di bawah batas maksimal, jadi tidak ada bagian suara yang rusak saat diubah menjadi tulisan.',
      'Semua tombol, isian, dan cara pakai aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.13',
    title: 'v2.0.13 — Suara Lebih Jelas & Pemeriksaan Jauh Lebih Cepat',
    isLatest: false,
    summary:
      'Pembaruan ini membuat suara pada video diperiksa lebih cepat, sekitar 2 sampai 4 kali lebih cepat dari sebelumnya. Suara yang pelan atau jauh, serta kata-kata bahasa Inggris dan istilah khusus, kini dibuat lebih jelas dulu sebelum diubah menjadi tulisan, sehingga lebih mudah dikenali dengan benar dan tidak mudah tertukar.',
    highlights: [
      'Suara yang pelan atau jauh kini didengarkan lebih jelas, termasuk ucapan yang suaranya kecil, sehingga kata yang diucapkan tidak mudah hilang atau tertukar.',
      'Kata-kata bahasa Inggris dan istilah khusus kini lebih mudah dikenali dengan tepat saat suara diubah menjadi tulisan.',
      'Pemeriksaan video kini berjalan jauh lebih cepat karena potongan suara yang ada bicara digabung menjadi satu, dan pemeriksaan gambar dilakukan bersamaan dengan pemeriksaan suara.',
      'Semua tombol, isian, dan cara pakai aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.12',
    title: 'v2.0.12 — Perlindungan Keamanan Lebih Ketat',
    isLatest: false,
    summary:
      'Pembaruan kecil ini memperketat perlindungan keamanan aplikasi. Kunci Google milik Bapak/Ibu sekarang selalu diminta langsung dari perangkat sendiri setiap kali aplikasi meminta bantuan penilaian video, jadi tidak ada lagi kunci cadangan dari server yang dipakai bersama.',
    highlights: [
      'Setiap permintaan penilaian video kini wajib memakai Kunci Google milik Bapak/Ibu sendiri yang tersimpan di perangkat ini.',
      'Bila Kunci Google belum diisi, aplikasi langsung menolak permintaan dengan pesan yang jelas agar kunci tidak terpakai oleh orang lain.',
      'Cara pakai, tombol, dan tampilan aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.11',
    title: 'v2.0.11 — Peredam Suara Latar Menyala Sendiri Saat Dibutuhkan',
    isLatest: false,
    summary:
      'Sekarang aplikasi bisa mendeteksi sendiri apakah video direkam di ruangan yang ramai atau sudah cukup tenang. Kalau suara latarnya ramai, peredam bising langsung menyala otomatis; kalau suaranya sudah jelas, audio dipakai apa adanya. Bapak/Ibu tidak perlu lagi menyalakan atau mematikan kotak centang "Mode Ruangan Bising" secara manual.',
    highlights: [
      'Kotak centang "Mode Ruangan Bising" di halaman awal sudah dihapus karena aplikasi kini memeriksa tingkat kebisingan setiap video secara otomatis.',
      'Bila video terdeteksi direkam di ruangan ramai, suara latar diredam lebih dulu sebelum diubah menjadi tulisan, termasuk saat tombol Cek Audio dipakai.',
      'Bila suara video sudah cukup jelas, aplikasi memakai audio aslinya tanpa peredam tambahan, sehingga proses tetap cepat dan hasilnya tetap akurat.',
      'Saat suara latar ramai terdeteksi, aplikasi menampilkan pemberitahuan singkat bahwa peredam bising otomatis sedang diaktifkan. Semua tombol dan cara pakai lainnya tetap sama.',
    ],
  },
  {
    version: '2.0.10',
    title: 'v2.0.10 — Bagian Video yang Sepi Kini Dilewati Otomatis',
    isLatest: false,
    summary:
      'Sekarang, sebelum suara diubah menjadi tulisan, aplikasi memeriksa dulu bagian mana yang ada suara bicara dan bagian mana yang sepi. Bagian yang sepi langsung dilewati, jadi tulisan hasil akhirnya lebih bersih dan prosesnya lebih cepat.',
    highlights: [
      'Bagian video yang hanya berisi diam atau sepi kini dilewati otomatis sebelum diubah menjadi tulisan, sehingga tidak ada tulisan kosong atau suara latar yang ikut tercatat.',
      'Hanya bagian yang benar-benar ada suara orang berbicara yang diproses, jadi pemeriksaan suara berjalan lebih cepat.',
      'Waktu bicara pada setiap tulisan tetap sama seperti waktu aslinya di video, jadi tetap mudah ditemukan saat diperiksa ulang.',
      'Bila pemeriksa bagian sepi ini tidak bisa berjalan, aplikasi tetap memakai cara lama. Semua tombol dan cara pakai lainnya tidak berubah.',
    ],
  },
  {
    version: '2.0.9',
    title: 'v2.0.9 — Opsi Baru untuk Video yang Direkam di Ruangan Ramai',
    isLatest: false,
    summary:
      'Sekarang ada pilihan baru "Mode Ruangan Bising" di halaman awal, tepat di bawah pilihan model AI penilai. Pilihan ini membantu meredam suara latar seperti kipas, AC, atau suara orang lain, supaya suara petugas dan nasabah lebih mudah didengar dengan jelas. Pilihan ini cukup dinyalakan hanya bila videonya memang direkam di ruangan yang ramai.',
    highlights: [
      'Pilihan "Mode Ruangan Bising (Redam Suara Latar)" bisa dinyalakan atau dimatikan di halaman awal, dan pilihan Bapak/Ibu tetap tersimpan di perangkat ini untuk dipakai berikutnya.',
      'Bila dinyalakan, suara latar diredam lebih dulu sebelum diubah menjadi tulisan, termasuk saat tombol Cek Audio dipakai untuk memeriksa ulang suara.',
      'Bila dimatikan atau suara pada video sudah cukup jelas, cara kerja aplikasi tetap sama seperti sebelumnya. Semua tombol dan cara pakai lainnya tidak berubah.',
    ],
  },
  {
    version: '2.0.8',
    title: 'v2.0.8 — Suara Diperiksa Dua Alat Sekaligus, Hasilnya Lebih Jelas',
    isLatest: false,
    summary:
      'Sekarang bila Bapak/Ibu sudah mengisi kunci Groq dan kunci Deepgram sekaligus, suara pada video didengarkan oleh kedua alat pendengar itu pada saat yang sama. Hasil keduanya lalu saling diperiksa, dan Google memeriksa lagi bunyi aslinya, supaya kata, angka, dan istilah BRI lebih jelas dan tidak mudah salah dengar.',
    highlights: [
      'Dua alat pendengar suara (Groq dan Deepgram) kini bekerja bersamaan, bukan bergantian, sehingga hasil tulisan lebih cepat diperiksa dua kali.',
      'Deepgram dipakai sebagai pegangan utama untuk urutan bicara dan waktu setiap ucapan, sedangkan Groq dipakai untuk memeriksa kata Bahasa Indonesia, angka, dan istilah BRI-nya.',
      'Google tetap memeriksa bunyi asli suaranya sebelum tulisan dipakai untuk menilai, dan tidak boleh menambah kata yang sebenarnya tidak diucapkan.',
      'Bila hanya satu kunci yang diisi, aplikasi tetap berjalan dengan satu alat pendengar itu saja. Bila keduanya kosong atau gagal, aplikasi tetap memakai Google seperti sebelumnya, dan semua tombol serta cara pakai tetap sama.',
    ],
  },
  {
    version: '2.0.7',
    title: 'v2.0.7 — Suara Lebih Jelas & Istilah BRI Lebih Tepat',
    isLatest: false,
    summary:
      'Pembaruan kecil ini membuat suara pada video lebih jelas saat diubah menjadi tulisan. Istilah khas BRI seperti BRImo, BritAma, QLola, QRIS, IKO, dan Tabungan Emas kini lebih mudah dikenali, dan bagian audio yang hanya berisi hening atau suara latar tidak lagi dianggap sebagai ucapan.',
    highlights: [
      'Suara yang kurang jelas kini ditangani lebih rapi, sehingga teks yang dihasilkan lebih sesuai dengan yang benar-benar diucapkan.',
      'Istilah BRI seperti BRImo, BritAma, QLola, QRIS, IKO, Reksadana, dan Tabungan Emas lebih mudah dikenali walau diucapkan cepat.',
      'Saat audio hanya berisi hening atau suara latar, aplikasi tidak lagi menambah kalimat yang sebenarnya tidak diucapkan.',
      'Semua tombol, isian, dan cara pakai aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.6',
    title: 'v2.0.6 — Tombol Kelola Langsung Lompat ke Bagian yang Dimaksud',
    isLatest: false,
    summary:
      'Di halaman awal, tombol Kelola pada bagian Ingatan Aplikasi sekarang langsung membuka Pengaturan dan melompat tepat ke bagian Ingatan Belajar & Kata Khusus. Tidak perlu lagi menggulir layar mencari-cari sendiri.',
    highlights: [
      'Menekan tombol Kelola langsung membawa Bapak/Ibu ke bagian Ingatan Belajar & Kata Khusus di Pengaturan.',
      'Bagian yang dituju berhenti tepat di tengah layar, jadi tidak terpotong atau tersembunyi di balik tepi atas.',
      'Geseran layar tetap lembut, dan otomatis tidak bergerak bagi perangkat yang disetel untuk mengurangi gerakan.',
      'Semua tombol, isian, dan cara pakai aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.5',
    title: 'v2.0.5 — Dua Kotak di Halaman Awal Kini Rapi Sampai Bawah',
    isLatest: false,
    summary:
      'Di halaman awal, kotak panduan dan kotak evaluasi video sekarang tingginya sama dan rapi sampai ke bawah. Tidak ada lagi ruang kosong menganggur di sudut kiri bawah, jadi tampilannya terlihat lebih seimbang dan enak dipandang.',
    highlights: [
      'Ruang kosong di sudut kiri bawah halaman awal sudah diisi, sehingga kedua kotak tampak sejajar dan rapi.',
      'Bagian Ingatan Aplikasi & Kesiapan Pemeriksaan kini menempel rapi di dasar kotak kirinya.',
      'Tombol Mulai Evaluasi Video tetap berada di tempatnya dan tidak ikut bergeser walaupun kotak panduan bertambah panjang.',
      'Semua tombol, isian, dan cara pakai aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.4',
    title: 'v2.0.4 — Panduan Ditulis Ulang Jadi Lebih Mudah Dimengerti',
    isLatest: false,
    summary:
      'Semua panduan ditulis ulang memakai bahasa sehari-hari yang hangat dan mudah, supaya Bapak/Ibu dan orang tua bisa mengikuti setiap langkah tanpa bingung — mulai dari cara memasang kunci Google, mengunggah video, merekam suara, sampai memasang alat bantu kecil di laptop.',
    highlights: [
      'Panduan pemakaian, tips mengunggah dan merekam video, serta cara memasang alat bantu Chrome kini memakai langkah nomor 1, 2, 3 yang jelas dan berurutan.',
      'Nama tombol di website tetap ditulis persis seperti aslinya, misalnya Get API key dan Create API key, supaya Bapak/Ibu mudah menemukannya. Penjelasan kata-kata teknis yang membingungkan sudah diganti dengan penjelasan manfaatnya dalam bahasa biasa.',
      'Penjelasan kunci Google, Groq, dan Deepgram kini menerangkan gunanya dengan sederhana: untuk menilai video, mengubah suara menjadi tulisan, dan membedakan suara petugas dan nasabah.',
      'Bagian ingatan belajar juga diperjelas: aplikasi mengingat perbaikan dari auditor dan kata-kata khusus BRI, tersimpan hanya di perangkat ini, dan bisa dihapus kapan saja.',
      'Tampilan, tombol, dan cara kerja aplikasi tidak berubah sama sekali — hanya bahasanya yang dibuat lebih ramah dan mudah diikuti.',
    ],
  },
  {
    version: '2.0.3',
    title: 'v2.0.3 — Panduan Kunci di Pengaturan Lebih Rapi',
    isLatest: false,
    summary:
      'Di menu Pengaturan, setiap kunci (Google/Gemini, Groq, dan Deepgram) kini punya kotak penjelasan singkat dan panduan 3 langkah yang bisa dibuka-tutup, jadi cara mendapatkannya secara gratis lebih mudah ditemukan.',
    highlights: [
      'Kunci Google diberi tanda yang jelas bahwa kunci ini wajib untuk menilai video dan memeriksa isi skrip.',
      'Kunci Groq dan Deepgram diberi tanda opsional: boleh diisi agar suara lebih cepat dan akurat, boleh dikosongkan bila belum memilikinya.',
    ],
  },
  {
    version: '2.0.2',
    title: 'v2.0.2 — Kotak Isian Tetap di Tempatnya',
    isLatest: false,
    summary:
      'Dua kotak utama di halaman awal kini tingginya mengikuti isinya masing-masing. Saat catatan khusus auditor dibuka, kotak video di sebelahnya tidak lagi ikut memanjang atau bergeser.',
    highlights: [
      'Membuka catatan khusus auditor tidak lagi menggeser tombol Mulai Evaluasi Video.',
      'Semua tombol dan cara pakai aplikasi tetap sama seperti sebelumnya.',
    ],
  },
  {
    version: '2.0.1',
    title: 'v2.0.1 — Tombol dan Kotak Panduan Terasa Lebih Halus',
    isLatest: false,
    summary:
      'Tombol kini terasa ditekan sebentar saat diklik, dan kotak panduan membuka serta menutup dengan lembut. Gerakan ini otomatis berhenti bagi Bapak/Ibu yang menyetel perangkatnya untuk mengurangi gerakan.',
    highlights: [
      'Tombol memberi rasa ditekan yang ringan saat diklik, tetap nyaman dipakai di HP dan laptop lama.',
      'Kotak catatan khusus auditor, panduan singkat, dan cara memasang alat bantu Chrome kini membuka dengan halus.',
      'Panduan yang bisa dibuka-tutup juga bergerak lembut, dan semua gerakan berhenti bila perangkat disetel untuk mengurangi gerakan.',
    ],
  },
  {
    version: '2.0.0',
    title: 'v2.0.0 — Lebih Aman, Lebih Teliti, dan Bisa Belajar dari Koreksi Auditor',
    isLatest: false,
    summary:
      'Aplikasi kini menjaga kunci pribadi Bapak/Ibu di perangkat masing-masing dengan lebih aman. Penilaiannya juga semakin teliti: aplikasi memperhatikan gerak dan gambar langsung di perangkat, membantu mengubah suara menjadi tulisan dengan kata-kata khas BRI yang tepat, memeriksa skrip dalam dua kali pemeriksaan, dan melanjutkan pemeriksaan dari bagian yang sudah selesai bila ada gangguan — tanpa perlu mengulang dari awal.',
    highlights: [
      'Kunci pribadi hanya dipakai di perangkat pemiliknya dan tidak dibagikan ke pengguna lain.',
      'Pemeriksaan gambar dan suara lebih teliti, termasuk mengenali istilah BRI agar tidak salah dengar dan membedakan suara petugas dan nasabah.',
      'Bila unggahan atau pemeriksaan terganggu karena kuota penuh, aplikasi mencoba lagi dan melanjutkan dari bagian terakhir yang sudah selesai.',
      'Koreksi dari auditor kini diingat aplikasi untuk pemeriksaan berikutnya, lengkap dengan kata-kata khusus BRI yang tersimpan aman di perangkat ini.',
      'Tampilan kini punya gerakan buka-tutup yang lembut dan nyaman dilihat.',
    ],
  },
  {
    version: '1.9.8',
    title: 'v1.9.8 — Status Kuota Per-Key, Checkpoint Stage 3–4 & Stabilitas SW',
    isLatest: false,
    summary:
      'Menambahkan pelacakan status kuota lokal per API Key di Settings, checkpoint hasil observasi visual Stage 3–4 agar rotasi key atau fallback model pada Stage 5 tidak mengulang dari awal, pengisian gap senyap >8 detik Deepgram dari audio, serta perlindungan Service Worker agar evaluasi aktif tidak terputus pembaruan latar belakang.',
    highlights: [
      'Status Key Lokal: Settings menampilkan badge status per key (Aktif • Nx hari ini, Limit 429, Invalid 401/403) dengan tombol Reset Status; key mentah tetap di-mask.',
      'Checkpoint Stage 3–4: fallback MODEL_CHAIN maupun rotasi key akibat 429 pada Stage 5 langsung melanjutkan dari Stage 5 tanpa mengulang observasi visual.',
      'Service Worker & Audio: clients.claim() pada activate kini menunggu konfirmasi SKIP_WAITING pengguna; pembersihan AudioContext dan warning TypeScript diperbaiki.',
    ],
  },
  {
    version: '1.9.7',
    title: 'v1.9.7 — Dukungan API Key AQ. & Rotasi Otomatis 401/403',
    summary:
      'Memperbaiki error 401 ACCESS_TOKEN_TYPE_UNSUPPORTED pada API Key baru Google AI Studio berawalan AQ. dengan mengirim key via header x-goog-api-key, memperluas rotasi multi-key ke error 401/403 selain 429, serta memperketat validasi dan sanitasi token.',
    highlights: [
      'Autentikasi AQ. & AIza: seluruh request Gemini File API (upload/status/delete) & generateContent kini memakai header x-goog-api-key tanpa ?key= di URL.',
      'Validasi & Parser: mendukung prefix AQ. dan AIza serta membersihkan spasi dan tanda kutip saat menyimpan key.',
      'Rotasi & Keamanan: evaluateVideoDirect otomatis beralih ke key berikutnya pada 401/403 maupun 429, dan maskApiKeyValues menyamarkan x-goog-api-key serta token AQ./AIza.',
    ],
  },
  {
    version: '1.9.6',
    title: 'v1.9.6 — Audit Keamanan, Efisiensi RAM Audio & Stabilitas Riwayat',
    summary:
      'Memperketat sanitasi API Key pada seluruh respons error server & recheck audio, mengurangi puncak pemakaian RAM browser saat pemotongan WAV 24 kHz pada video panjang dengan dekode audio satu kali, menambahkan batas ukuran payload pada handler lokal & Deepgram, serta menormalkan data riwayat lama agar bebas crash.',
    highlights: [
      'Keamanan: maskServerError di evaluateHandlers & masking di recheckAudioSegment mencegah kebocoran ?key=/API Key pada pesan error.',
      'Performa & Memori: decodeVideoAudioBuffer mendekode track audio video sekali saja per sesi chunking dan menghapus duplikasi ArrayBuffer (.slice(0)).',
      'Reliabilitas: batas payload 10 MB di server.ts (mountWebHandler) & api/deepgram/transcribe.ts serta normalisasi record riwayat di App.tsx.',
    ],
  },
  {
    version: '1.9.5',
    title: 'v1.9.5 — Multi-Key Gemini dengan Rotasi Otomatis saat Kuota 429 Habis',
    summary:
      'Settings kini menerima banyak Gemini API Key sekaligus (satu per baris atau pisahkan koma, badge menampilkan jumlah key aktif). Bila satu key kena kuota harian 429 persisten, evaluasi otomatis beralih ke key berikutnya (“Kuota Key #1 penuh, beralih ke Key #2...”) dan mengunggah ulang video/audio dengan key baru karena fileUri Gemini terikat key asal upload. Semua key tersimpan disanitasi dari pesan error/log UI.',
    highlights: [
      'Settings (custom_gemini_api_key): textarea multi-key dengan masking tampil/sembunyi, badge jumlah key aktif, serta konfirmasi sebelum menimpa/menghapus daftar key lama.',
      'evaluator: parseGeminiApiKeys membersihkan daftar key; evaluateVideoDirect merotasi key berikutnya pada 429 persisten dan mengulang upload agar fileUri valid untuk key baru.',
      'Keamanan: maskApiKeysInText menyembunyikan semua key tersimpan (termasuk parameter ?key=) dari pesan error yang tampil ke pengguna.',
    ],
  },
  {
    version: '1.9.4',
    title: 'v1.9.4 — Deepgram Jadi Ground Truth, Gemini Memoles Ejaan & Label Peran',
    summary:
      'Teks verbatim Deepgram Nova-3 di Stage 5 dan "Cek Audio" kini tidak lagi tampil mentah ALL-CAPS: Gemini menerima audio/chunk + teks Deepgram sekaligus untuk memperbaiki salah eja fonetik (mis. "MANG BRI" → "Bank BRI", "BERTERISASI" → "bertransaksi"), mengubahnya menjadi Bahasa Indonesia ber-tanda baca dengan label Petugas/Nasabah, dengan larangan keras berhalusinasi/menambah kata atau nama yang tidak diucapkan. Keyterm Deepgram juga kini selalu di-seed istilah inti BRI (Bank BRI, bertransaksi, BRImo, Reksadana, Tabungan Emas) di depan kata kunci skrip.',
    highlights: [
      'buildTranscriptPolishPrompt (evaluatorCore): Deepgram = ground truth, Gemini = formatter ejaan fonetik + ALL-CAPS → kalimat bersih + Speaker → Petugas/Nasabah; prompt melarang menambah kata/nama di luar segmen.',
      'Stage 5 & recheckAudioSegment ("Cek Audio"): hasil Deepgram dipoles Gemini bersama audio/chunk-nya; bila pemolesan gagal, otomatis beralih ke transkripsi/re-verify Gemini — teks ALL-CAPS mentah tidak pernah dipakai apa adanya.',
      'Keyterm Deepgram: Bank BRI, bertransaksi, BRImo, Reksadana, Tabungan Emas selalu pertama, lalu kata kunci skrip (total maks 30, tanpa duplikat/generik).',
    ],
  },
  {
    version: '1.9.3',
    title: 'v1.9.3 — Perbaikan 500 Deepgram di Vercel & Filter Keyterm Generik',
    summary:
      '/api/deepgram/transcribe kini mandiri (tanpa impor lintas folder) dengan bodyParser nonaktif dan handler berlapis try/catch yang membalas error JSON bersih alih-alih 500 kosong di Vercel. Kata generik skrip (FILE, PANDUAN, ROLEPLAY, SCRIPT, CHECKLIST) disaring dari keyterm Deepgram, dan Stage 5 menampilkan pesan progres eksplisit saat beralih ke transkripsi Gemini.',
    highlights: [
      'api/deepgram/transcribe: helper sendJson inline, config bodyParser:false, seluruh handler dibungkus try/catch JSON 500.',
      'evaluator: filter keyterm generik FILE/PANDUAN/ROLEPLAY/SCRIPT/CHECKLIST; fallback Deepgram->Gemini kini via onStageProgress Stage 5.',
    ],
  },
  {
    version: '1.9.2',
    title: 'v1.9.2 — Timeout 120 Detik & Progres Live Stage 3–6',
    summary:
      'Permintaan Gemini generateContent kini dibungkus AbortController dengan timeout 120 detik per request, sehingga request yang macet berhenti bersih lalu memicu retry/fallback alih-alih hang selamanya. Selama menunggu lama dan retry backoff 429/503/500, detail tahap Stage 3–6 diperbarui live (hitungan mundur coba ulang + elapsed detik) lewat onStageProgress agar persentase tidak terlihat beku.',
    highlights: [
      'callDirectGemini: AbortController timeout 120_000 ms per request generateContent; timeout dilempar sebagai error 408 yang dapat di-retry/fallback (batal manual tetap AbortError).',
      'onWaitProgress tiap 5 dtk memperbarui detail Stage 3/5/6/7 ("menunggu respons Gemini N dtk (timeout 120 dtk)..."); retry 429/503/500 kini "Server sibuk (503), coba ulang 2/3 dalam 10 dtk..." via onStageProgress + onStatus.',
    ],
  },
  {
    version: '1.9.1',
    title: 'v1.9.1 — Deepgram Nova-3 Opsional di Stage 5 & Cek Audio',
    summary:
      'Stage 5 (selain mode visual_inspection) dan tombol "Cek Audio" kini dapat memakai Deepgram Nova-3 bila Deepgram API Key opsional diisi di Settings: audio WAV 24 kHz diiris 70 detik (overlap 3 detik, di bawah batas Vercel) dengan keyterm BRI dari skrip, lalu diformat [MM:SS] Speaker. Bila kunci kosong atau Deepgram gagal, transkripsi otomatis fallback ke Gemini 24 kHz — evaluasi tidak berhenti.',
    highlights: [
      'Settings: input "Deepgram API Key (Opsional — Akurasi Audio Ekstra)" (password, localStorage custom_deepgram_key); kredit starter gratis $200 di console.deepgram.com.',
      'Stage 5 & recheckAudioSegment ("Cek Audio") memanggil POST /api/deepgram/transcribe per chunk 70 dtk overlap 3 dtk dengan keyterm skrip (maks 30) dan mendeduplikasi baris tumpang-tindih.',
      'Fallback aman: kunci kosong/Deepgram error -> jalur Gemini 24 kHz yang sudah ada, tanpa membatalkan evaluasi.',
    ],
  },
  {
    version: '1.9.0',
    title: 'v1.9.0 — Proxy Transkripsi Deepgram Nova-3',
    summary:
      'Endpoint proxy baru POST /api/deepgram/transcribe (Vercel serverless + Express dev) meneruskan audio mentah wav/webm ke Deepgram Nova-3 bahasa Indonesia dengan diarization dan utterances, mengembalikan utterances ternormalisasi {startSec, endSec, speaker, text} beserta fullText. Kunci API diambil dari header x-deepgram-key atau env server DEEPGRAM_API_KEY dan disanitasi dari pesan/log error.',
    highlights: [
      'POST /api/deepgram/transcribe menerima body audio mentah audio/wav atau audio/webm, header x-deepgram-key (fallback DEEPGRAM_API_KEY), serta keyterm BRI opsional dari query/header (maksimal 30 istilah, diteruskan sebagai parameter keyterm berulang).',
      'Respons Deepgram Nova-3 (model=nova-3, language=id, diarize, smart_format, utterances) dinormalisasi menjadi { utterances: [{startSec,endSec,speaker,text}], fullText } dengan timeout upstream 120 detik.',
    ],
  },
  {
    version: '1.8.12',
    title: 'v1.8.12 — Transkripsi Audio Video Panjang per Chunk 150 Detik',
    summary:
      'Untuk video non-visual_inspection berdurasi lebih dari 3 menit, Stage 5 kini mengiris audio WAV 24 kHz menjadi chunk 150 detik dengan overlap 5 detik, mentranskripsikannya berurutan dengan offset timestamp asli, lalu menggabungkannya tanpa baris [MM:SS] duplikat. Jika ekstraksi atau satu chunk gagal, transkripsi otomatis jatuh ke audio dari file video yang sudah terunggah — evaluasi tidak berhenti. Video ≤3 menit dan mode visual_inspection tidak berubah.',
    highlights: [
      'Stage 5 chunked (>180 dtk, non-visual_inspection): extractAudioBlobFromVideo per rentang 150 dtk (Overlap 5 dtk), buildAudioTranscriptPrompt(guidesText, startSec), progres "Audio i/total", dedup baris tumpang-tindih.',
      'Fallback aman: kegagalan ekstraksi/chunk memakai fileUri video yang sudah terunggah; file audio chunk sementara dihapus di finally.',
    ],
  },
  {
    version: '1.8.11',
    title: 'v1.8.11 — Kejernihan Suara Otomatis 24 kHz & Ketelitian Fonetik Angka/Nama',
    summary:
      'Audio WAV hasil ekstraksi kini 24000 Hz mono dengan rantai kejernihan bicara otomatis (high-pass 85 Hz, peaking +4 dB @ 3000 Hz, kompresor + normalisasi puncak) agar suara pelan/jauh terdengar sejelas suara depan. Prompt transkripsi audio kini mendukung offset chunk (chunkOffsetSec) pada timeline asli dan mewajibkan ketelitian fonetik untuk nominal rupiah, gram/rate, tanggal, dan nama nasabah — bunyi yang tertutup bising ditulis "[tidak terdengar jelas]" tanpa tebakan.',
    highlights: [
      'extractAudioBlobFromVideo: WAV mono 24000 Hz + OfflineAudioContext chain High-Pass 85 Hz -> Peaking +4 dB @ 3000 Hz (Q 1.2) -> DynamicsCompressor -> peak normalization.',
      'buildAudioTranscriptPrompt(guidesText, chunkOffsetSec?): timestamp chunk digeser akurat ke timeline video asli (bentuk angka maupun options.chunkOffsetSec didukung).',
      'Ketelitian fonetik wajib untuk rupiah, gram/rate, tanggal, dan nama nasabah; segmen bising ditulis "[tidak terdengar jelas]" bukan ditebak.',
    ],
  },
  {
    version: '1.8.10',
    title: 'v1.8.10 — Update PWA Menunggu Klik & Proteksi Muat Ulang Saat Evaluasi',
    summary:
      'Versi baru aplikasi tidak lagi mengambil alih halaman secara otomatis dan tidak memuat ulang saat video sedang diunggah/dievaluasi: pembaruan PWA hanya aktif setelah tombol "Muat Ulang" diklik, penutupan/muat ulang halaman saat evaluasi berjalan meminta konfirmasi, dan reset panduan mingguan dilewati selama evaluasi aktif.',
    highlights: [
      'Service worker tidak lagi skipWaiting otomatis saat install; aktivasi menunggu pesan SKIP_WAITING dari tombol "Muat Ulang".',
      'Dialog konfirmasi beforeunload selama evaluasi aktif mencegah kehilangan progres unggah/evaluasi video.',
      'Pemeriksaan siklus mingguan pada focus/visibilitychange melewati reset state guides saat evaluasi sedang berjalan.',
    ],
  },
  {
    version: '1.8.9',
    title: 'v1.8.9 — Label Progres & Tombol Audio Khusus Inspeksi Visual',
    summary:
      'Khusus mode visual_inspection, label progres Stage 4/5/6 kini memakai wording inspeksi visual (Stage 5 ditandai dilewati) dan tombol "Cek Audio" / "Transkrip Ulang (100% Audio)" pada hasil disembunyikan. Mode roleplay dan hybrid tidak berubah: label Stage 1–7 dan semua alat cek audio tetap aktif.',
    highlights: [
      'Stage 4/5/6 untuk visual_inspection: "Observasi fisik visual", "Transkripsi audio dilewati", "Cross-check skrip visual" — hanya bila auditMode === visual_inspection.',
      'Tombol Cek Audio (kartu temuan & baris transkrip) dan Transkrip Ulang (100% Audio) disembunyikan pada hasil visual_inspection; tetap tampil untuk roleplay dan hybrid.',
    ],
  },
  {
    version: '1.8.8',
    title: 'v1.8.8 — Mode Inspeksi Visual Melewati Ekstraksi & Transkripsi Audio',
    summary:
      'Khusus mode visual_inspection yang terdeteksi Stage 1, evaluasi tidak lagi mengekstrak/mengunggah audio WAV dan melewati pass transkripsi audio-only (Stage 5), sehingga penilaian murni dari bukti visual. Penalti kejelasan audio juga dikeluarkan dari skor akurasi AI pada mode ini.',
    highlights: [
      'Stage 2: ekstraksi & unggah WAV 16 kHz dilewati; Stage 5: transkripsi audio-only dilewati dengan status "dilewati" pada progress — hanya untuk auditMode visual_inspection.',
      'aiAccuracyScore/aiAccuracyReason untuk visual_inspection tidak lagi dikurangi segmen audio tidak jelas; penalti bukti visual tidak jelas tetap berlaku.',
      'Mode roleplay dan hybrid tidak berubah: ekstraksi WAV, Stage 5, dan penalti audio tetap berjalan seperti sebelumnya.',
    ],
  },
  {
    version: '1.8.7',
    title: 'v1.8.7 — Baris Transkrip yang Direvisi dari Audio Kini Ditandai',
    summary:
      'Setelah Transkrip Ulang penuh atau "Cek Audio" satu baris diterapkan, banner hijau kini menyebutkan persis timestamp yang berubah (mis. "2 bagian direvisi: [00:10], [00:43]") atau "Tidak ada perubahan teks" bila hasilnya sama. Baris yang berubah diberi label "Direvisi Audio" dan teks sebelumnya dapat dilihat lewat baris "Sebelumnya: ...".',
    highlights: [
      'Banner hasil penerapan mencantumkan jumlah dan daftar timestamp yang direvisi, atau menyatakan tidak ada perubahan teks.',
      'Baris hasil revisi audio diberi pill "Direvisi Audio" dengan sorotan halus.',
      'Teks sebelum revisi tampil sebagai baris "Sebelumnya: ..." yang dapat dibuka-tutup untuk membandingkan perubahan.',
    ],
  },
  {
    version: '1.8.6',
    title: 'v1.8.6 — Transkrip Ulang Penuh Tampil Per Baris Timestamp',
    summary:
      'Perbaikan transkrip ulang 100% audio yang sebelumnya menyatu menjadi satu baris panjang di [00:00]: hasil kini dipecah per penanda [MM:SS] menjadi baris-baris terpisah (mis. [00:00] Satpam, [00:03] Nasabah), masing-masing dengan tombol "Cek Audio"-nya sendiri. Cek audio satu baris juga kini memperbarui baris itu saja tanpa awalan "Audio 100%:" ganda.',
    highlights: [
      'Parser hasil re-check memecah teks per penanda [MM:SS] (awalan "Audio 100%:" dan pemisah "- " dibuang), bukan lagi per baris teks.',
      'Tiap baris hasil transkrip ulang penuh tampil sebagai baris tersendiri dengan tombol "Cek Audio" masing-masing.',
      'Cek Audio satu baris memperbarui hanya baris tersebut secara bersih, tanpa duplikasi awalan "Audio 100%:".',
    ],
  },
  {
    version: '1.8.5',
    title: 'v1.8.5 — Upload Foto Checklist & Label Mode Audit di Hasil',
    summary:
      'Panduan minggu ini kini dapat berupa foto/screenshot checklist (.jpg, .jpeg, .png, .webp) — gambar besar otomatis diperkecil sebelum disimpan aman di perangkat, lengkap dengan thumbnail. Hasil evaluasi menampilkan mode audit terdeteksi (Roleplay Layanan, Inspeksi Visual, atau Gabungan) dan label netral "Cek Fisik" untuk poin yang memang tidak dapat dibuktikan dari video.',
    highlights: [
      'Uploader panduan menerima foto checklist jpg/png/webp (drag & drop juga bisa), diperkecil otomatis bila besar, disimpan di IndexedDB weekly_guides dengan thumbnail.',
      'Pill mode audit (Roleplay Layanan / Inspeksi Visual / Gabungan) tampil di header hasil evaluasi.',
      'Poin NON_VIDEO yang tidak terlihat di video diberi label netral "Cek Fisik" — bukan temuan kesalahan dan tidak menurunkan skor.',
    ],
  },
  {
    version: '1.8.4',
    title: 'v1.8.4 — Panduan Adaptif: Roleplay, Inspeksi Fisik, dan Foto Checklist',
    summary:
      'Pipeline evaluasi kini menyesuaikan diri dengan panduan yang diunggah: Stage 1 mengklasifikasikan panduan menjadi roleplay, inspeksi visual, atau hybrid dan menandai bukti yang dibutuhkan tiap poin (visual, audio, keduanya, atau non-video). Pada mode inspeksi, pemeriksaan frame-demi-frame diutamakan, dialog/SLA tidak dihukum bila audio hanya musik latar, poin non-video yang tidak terlihat di video ditandai jujur tanpa mengurangi skor akurasi AI, dan panduan foto (JPG/PNG/WebP) dapat dilampirkan langsung sebagai gambar.',
    highlights: [
      'Stage 1: auditMode (roleplay | visual_inspection | hybrid) + evidenceType per poin checklist (VISUAL | AUDIO | VISUAL+AUDIO | NON_VIDEO) pada prompt dan skema JSON Stage 6',
      'Mode visual_inspection: Stage 3-4 memprioritaskan bukti fisik terlihat; Stage 5 mencatat musik latar tanpa narasi apa adanya; poin NON_VIDEO yang tidak ditunjukkan ditandai "Tidak dapat diverifikasi dari video" tanpa findings, baris WhatsApp, re-verify, atau penalti aiAccuracyScore',
      'Panduan gambar image/jpeg|png|webp diteruskan evaluateVideoDirect sebagai inlineData ke audit Stage 6 (parseImageFile + buildGuideImageParts), berdampingan dengan panduan teks',
    ],
  },
  {
    version: '1.8.3',
    title: 'v1.8.3 — Teks Info Update Tidak Melebar ke Samping',
    summary:
      'Perbaikan tampilan pop-up "Apa yang Baru?" dan daftar Riwayat Update di Pengaturan: teks yang panjang kini turun ke baris berikutnya dengan rapi, tidak lagi mendorong modal melebar ke samping sampai teks terpotong.',
    highlights: [
      'Pop-up info update tidak lagi melebar ke samping saat membaca catatan versi yang panjang.',
      'Daftar Riwayat Update di Pengaturan memakai pemenggalan teks yang sama, tetap rapi di layar kecil.',
      'Catatan versi 1.8.0 sampai 1.8.2 ditulis ulang lebih singkat dan mudah dibaca.',
    ],
  },
  {
    version: '1.8.2',
    title: 'v1.8.2 — Perbaikan Layar Putih Saat Aplikasi Dibuka',
    summary:
      'Aplikasi tidak lagi menampilkan layar putih saat pertama kali dibuka dengan antrean kosong. File video hanya dibaca bila item antrean dan hasil yang ditampilkan benar-benar ada.',
    highlights: [
      'Layar putih saat aplikasi dibuka dengan antrean kosong sudah diperbaiki.',
      'Pemeriksaan sumber audio kini menunggu item antrean aktif dan hasil yang ditampilkan tersedia.',
      'Riwayat tersimpan yang kosong atau rusak disaring otomatis saat aplikasi dimuat.',
    ],
  },
  {
    version: '1.8.1',
    title: 'v1.8.1 — Meter Akurasi AI & Catatan Auditor',
    summary:
      'Hasil evaluasi kini menampilkan meter Akurasi Analisis AI (1–100%, dengan penjelasan singkat), label "Terverifikasi" atau "Perlu Cek" pada setiap temuan, dan Catatan Khusus Auditor yang tersimpan otomatis di perangkat untuk dipakai pada evaluasi berikutnya.',
    highlights: [
      'Meter Akurasi Analisis AI di bagian atas hasil, lengkap dengan angka dan satu kalimat penjelasan.',
      'Label "Terverifikasi" atau "Perlu Cek" pada setiap temuan; tombol Cek Audio disorot untuk temuan yang perlu dicek.',
      'Catatan Khusus Auditor dapat diisi di kartu Panduan, tersimpan otomatis, dan diteruskan ke evaluasi berikutnya.',
    ],
  },
  {
    version: '1.9.0',
    title: 'v1.9.0 — Glosarium BRI, Catatan Auditor, Validasi SLA & Skor Akurasi AI Jujur',
    summary:
      'Prompt audio kini menerima glosarium perbankan BRI dan kata kunci dinamis yang diekstrak dari skrip (produk, nominal, frasa wajib) agar angka/produk tidak salah dengar; auditor dapat menyertakan catatan khusus opsional (auditorNotes) yang disuntikkan sebagai aturan penilaian wajib pada audit Pass 2. Setiap temuan kini berlabel confidence verified/uncertain, timestamp yang melebihi durasi video di-clamp/dibuang, durasi inti SLA dihitung matematis ulang, dan hasil dilengkapi skor akurasi AI jujur 1–100 beserta alasan satu kalimat (diturunkan untuk audio/visual tidak jelas, temuan uncertain, koreksi timestamp/SLA, dan mismatch re-verify Stage 7).',
    highlights: [
      'BRI_GLOSSARY_HINTS + extractScriptKeywords diteruskan ke buildAudioTranscriptPrompt (transkrip tetap literal dari audio, tanpa autokoreksi angka dari skrip)',
      'auditorNotes opsional diteruskan evaluateVideoViaServer → evaluateVideoDirect → generateDirectContent → buildPass2AuditPrompt sebagai mandatory grading rules',
      'postValidateEvaluationResult: clamp/drop timestamp di luar durasi sumber, hitung ulang core SLA (0 ≤ core ≤ total), tag confidence per finding, dan skor aiAccuracyScore/aiAccuracyReason deterministik 1 kalimat',
      'Schema Pass 2 mewajibkan confidence pada findings serta aiAccuracyScore/aiAccuracyReason; alur upload, antrean, dan tampilan hasil tidak berubah',
    ],
  },
  {
    version: '1.8.0',
    title: 'v1.8.0 — Progres Live 7 Tahap & Transkrip Ulang Audio',
    summary:
      'Evaluasi kini menampilkan progres langsung 7 tahap. Setelah hasil keluar, pengguna dapat mentranskripsikan ulang seluruh audio atau mengecek ulang satu rentang audio tertentu, lalu menerapkan hasilnya ke transkrip.',
    highlights: [
      'Indikator progres 7 tahap selama evaluasi; tahap terakhir hanya menyala saat pemeriksaan ulang audio berjalan.',
      'Tombol "Transkrip Ulang (100% Audio)" untuk mentranskripsikan ulang seluruh audio dari awal.',
      'Tombol "Cek Audio" pada baris transkrip untuk mendengarkan ulang satu rentang singkat, dengan petunjuk opsional.',
      'Hasil cek dapat diterapkan ke transkrip; ringkasan akhir tidak berubah.',
      'Hasil lama dari Riwayat meminta memilih ulang file video sebelum cek audio dipakai.',
    ],
  },
  {
    version: '1.7.8',
    title: 'v1.7.8 — Jejak Penyedia Alternatif Dihapus Sepenuhnya, Gemini-Only',
    summary:
      'Sisa penyebutan penyedia dan model alternatif non-Gemini dibersihkan dari seluruh aplikasi (pemilih model, Pengaturan, riwayat changelog, dan fixture test). Alur evaluasi kini murni Gemini: 4 Hydrogen → 4 Hydrogen Cepat → 3.8 Flash → 3.6 Flash, dengan mode Auto (resolveInitialModel) berbasis durasi video seperti semula.',
    highlights: [
      'Tidak ada lagi nama penyedia eksternal, model pihak ketiga, kunci API lama, maupun handler transkripsi audio/frame di kode aplikasi',
      'Disclaimer UI tetap hanya memakai redaksi "Sistem ini adalah AI dan dapat membuat kesalahan..."',
      'MODEL_CHAIN dan rantai fallback langsung tetap eksklusif Gemini sesuai urutan hydrogen → hydrogen-fast → 3.8-flash → 3.6-flash',
    ],
  },
  {
    version: '1.7.7',
    title: 'v1.7.7 — Auto Kembali Gemini-Only, Penyedia Alternatif Dihapus',
    summary:
      'Integrasi penyedia alternatif pihak ketiga dihapus: pemilih model, mode Auto, dan rantai fallback kini murni Gemini (4 Hydrogen → 4 Hydrogen Cepat → 3.8 Flash → 3.6 Flash). Kolom API Key penyedia alternatif dan panduan opsionalnya di Pengaturan juga dihapus; kunci lama yang tersimpan di perangkat tidak lagi dibaca.',
    highlights: [
      'Model pihak ketiga gratis dihapus dari pemilih model',
      'Handler audio-frame penyedia alternatif (transkripsi WAV, frame JPEG, panggilan eksternal) dihapus dari jalur evaluasi langsung maupun server',
      'Auto (resolveInitialModel) dan MODEL_CHAIN kembali eksklusif Gemini sesuai urutan hydrogen → hydrogen-fast → 3.8-flash → 3.6-flash',
      'Input API Key penyedia alternatif dan accordion panduannya dihapus dari menu Settings',
    ],
  },
  {
    version: '1.7.6',
    title: 'v1.7.6 — Auto: Fallback Otomatis Model Eksternal ke Gemini',
    summary:
      'Di mode Auto, bila model eksternal gratis gagal permanen (HTTP 401, 402, atau 429 free-models-per-day), evaluasi langsung beralih ke rantai Gemini tanpa mencoba model eksternal lain atau mengulang backoff. Transkrip audio yang sudah dibuat sebelum kegagalan dipakai ulang sebagai konteks tambahan pada prompt Gemini.',
    highlights: [
      'Auto + model eksternal 401/402/429 (free-models-per-day) → lewati sisa model eksternal, langsung Gemini 4 Hydrogen → 4 Hydrogen Cepat → 3.8 Flash → 3.6 Flash',
      'Transkrip audio bertimestamp yang sudah dibuat diteruskan ke prompt fallback Gemini (jalur API key pribadi maupun server) dan dipakai ulang antarpercobaan model eksternal agar tidak mentranskripsi ulang',
      'Pilihan model manual (termasuk model eksternal manual) tidak berubah dan tetap satu model tanpa fallback Gemini',
    ],
  },
  {
    version: '1.7.5',
    title: 'v1.7.5 — Mode Auto Prioritaskan Model Eksternal + Transkripsi Audio',
    summary:
      'Mode Auto kini memeriksa kunci penyedia alternatif di perangkat: bila terisi, evaluasi dimulai dari model eksternal gratis pertama, dengan fallback ke model eksternal gratis kedua lalu rantai Gemini. Tanpa kunci tersebut, Auto tetap memakai rantai Gemini standar sesuai durasi video.',
    highlights: [
      'Auto + kunci penyedia alternatif terisi → rute pertama model eksternal gratis pertama, fallback model eksternal gratis kedua, lalu Gemini',
      'Pilihan model manual (termasuk model eksternal manual) tidak berubah dan tetap satu model',
      'Redaksi disclaimer AI di kedua lokasi UI digeneralisasi menjadi "Sistem ini adalah AI..."',
    ],
  },
  {
    version: '1.7.4',
    title: 'v1.7.4 — Panduan Opsional Penyedia Alternatif di Pengaturan API Key',
    summary:
      'Panduan langkah-demi-langkah penyedia alternatif kini tersedia sebagai accordion opsional di bawah kolom API key pada Pengaturan, sehingga setup default Gemini tetap ringkas.',
    highlights: [
      'Accordion "Panduan Penyedia Alternatif (Opsional)" tertutup secara default di bawah input API key penyedia eksternal',
      'Tautan langsung ke halaman pembuatan kunci model gratis dan kunci transkripsi audio gratis, dengan catatan hanya perlu saat beralih dari Gemini',
      'Gaya mengikuti accordion panduan yang sudah ada; alur Gemini dan model eksternal tidak berubah',
    ],
  },
  {
    version: '1.7.3',
    title: 'v1.7.3 — Model Eksternal Gratis via Transkripsi Audio + Frame JPEG (Saldo $0)',
    summary:
      'Model eksternal gratis tidak lagi menerima upload video mentah. Audio video ditranskripsi di browser, lalu model menerima transkrip bertimestamp + sampai 12 frame JPEG, sehingga bisa berjalan dengan saldo $0.',
    highlights: [
      'API Key transkripsi audio opsional (wajib untuk model eksternal gratis) di Settings > Konfigurasi API Key, tersimpan terpisah di perangkat',
      'Audio diekstrak di browser menjadi WAV 16kHz mono lalu ditranskripsi via layanan transkripsi audio (language: id, verbose_json) menjadi transkrip [MM:SS]',
      'Sampai 12 frame JPEG tersebar merata diambil via <canvas> dan dikirim sebagai image_url bersama SYSTEM_INSTRUCTION_V6 dan panduan resmi ke model eksternal',
      'Semua API key (termasuk kunci transkripsi) disensor dari pesan error; alur Gemini (server, BYOK, fallback, antrean) tidak berubah',
    ],
  },
  {
    version: '1.7.2',
    title: 'v1.7.2 — Dukungan Model Eksternal Gratis Omni-Modal (Opsional)',
    summary:
      'Model eksternal gratis omni-modal kini dapat dipilih sebagai alternatif Gemini, dengan API Key penyedia eksternal opsional yang tersimpan terpisah di perangkat.',
    highlights: [
      'Pilihan model baru di pemilih model: dua model eksternal gratis omni-modal lewat penyedia alternatif',
      'Pengaturan API Key penyedia eksternal opsional di Settings > Konfigurasi API Key tanpa mengubah Gemini API Key',
      'Saat model eksternal dipilih, video dikirim langsung sebagai video_url base64 ke penyedia eksternal bersama SYSTEM_INSTRUCTION_V6 dan panduan resmi, lalu hasilnya diparsing menjadi JSON evaluasi yang sama',
      'API key disensor dari pesan error; alur Gemini (server, BYOK, fallback, antrean) tidak berubah',
    ],
  },
  {
    version: '1.7.1',
    title: 'v1.7.1 — Reasoning-First Schema & Validasi Otomatis Pass 2',
    summary:
      'Tahap 2 kini memakai responseJsonSchema reasoning-first (scriptChecklist wajib pertama sebelum kesimpulan) dan post-validasi TypeScript deterministik untuk menyelaraskan findings, ringkasan WhatsApp, dan status SLA dengan durasi video.',
    highlights: [
      'scriptChecklist (point/met/timestamp/evidence) menjadi field pertama JSON Pass 2 agar seluruh poin skrip diaudit sebelum temuan dan kesimpulan ditulis',
      'Temuan substantif tidak lagi bisa hilang menjadi ringkasan "Tidak ada revisi..." kosong; catatan artikulasi/audio kurang jelas dibuang dari whatsappLines',
      'slaStatus diperiksa terhadap durasi video sumber sehingga total durasi dan LULUS/MELEBIHI SLA tetap akurat',
      'Alur dua tahap, fallback 1 Auto + 4 model, retry/backoff 5s/10s/20s, dan tampilan hasil tetap sama',
    ],
  },
  {
    version: '1.7.0',
    title: 'v1.7.0 — Two-Pass: Observasi Video Murni + Audit Skrip',
    summary:
      'Evaluasi kini berjalan dua tahap: Tahap 1 mendengarkan video tanpa skrip untuk menyusun transkrip verbatim dan observasi visual, lalu Tahap 2 mengaudit kesesuaian skrip secara teks untuk menghasilkan JSON final.',
    highlights: [
      'Tahap 1 menempatkan video sebelum prompt tanpa panduan/skrip, memakai mediaResolution HIGH (fallback aman bila tidak didukung)',
      'Tahap 2 mengirim hasil observasi + panduan resmi + SYSTEM_INSTRUCTION_V6 secara teks saja dengan temperature 0.1',
      'Progres UI menampilkan "Tahap 1/2: Mendengarkan audio & menyusun transkrip..." lalu "Tahap 2/2: Mengaudit kesesuaian skrip..."',
      'Fallback 1 Auto + 4 model, retry/backoff 5s/10s/20s, jeda antrean 10 detik, dan format ringkasan WhatsApp tetap sama',
    ],
  },
  {
    version: '1.6.1',
    title: 'v1.6.1 — Fokus Suara Peserta Selalu Aktif',
    summary:
      'Opsi "Fokus Suara Peserta" tidak lagi berupa centang manual. Penyaringan suara latar (adzan & kebisingan) kini otomatis aktif pada setiap evaluasi.',
    highlights: [
      'Kartu centang "Fokus Suara Peserta (Saring Suara Adzan & Kebisingan Latar)" dihapus dari tab Evaluasi',
      'Filter vokal dan instruksi AI untuk mengabaikan suara latar selalu berjalan tanpa perlu diaktifkan',
      'Alur upload, antrean video, dan tampilan hasil tidak berubah',
    ],
  },
  {
    version: '1.6.0',
    title: 'v1.6.0 — Tampilan Upload & Hasil Lebih Bersih',
    summary:
      'Pemutar pratinjau video inline dihapus agar alur upload, antrean, dan hasil evaluasi tetap ringkas. Timestamp [MM:SS] kini tampil sebagai badge statis yang rapi.',
    highlights: [
      'Pemutar <video> inline beserta object URL dan auto-play-nya dihapus dari tampilan upload maupun hasil',
      'Timestamp [MM:SS] pada transkrip dan temuan menjadi badge statis tanpa handler seek',
      'Kartu antrean video, progress bar evaluasi, tab ringkasan/transkrip/laporan lengkap, dan Salin WhatsApp tetap berfungsi',
    ],
  },
  {
    version: '1.5.1',
    title: 'v1.5.1 — Pratinjau Video Adaptif Potret & Lanskap',
    summary:
      'Wadah pemutar video kini mengikuti rasio asli video. Video potret (9:16) tampil ringkas tanpa bilah hitam lebar di samping, sedangkan video lanskap tetap melebar rapi hingga lebar kontainer.',
    highlights: [
      'Wrapper video memakai fit-content terpusat (w-fit max-w-full) sehingga tidak lagi dipaksa aspect-video penuh',
      'Video memakai w-auto h-auto max-h-[65vh] agar potret tetap proporsional dan lanskap tetap tajam',
      'Kontrol, subtitle, auto-play, dan seek timestamp [MM:SS] tidak berubah',
    ],
  },
  {
    version: '1.5.0',
    title: 'v1.5.0 — Pratinjau Video Lokal & Seek Timestamp',
    summary:
      'Pemutar video lokal langsung tampil begitu video dipilih/direkam, otomatis diputar senyap selama evaluasi AI berjalan, dan timestamp transkrip dapat diklik untuk melompat ke momen video.',
    highlights: [
      'Pratinjau video lokal dengan kontrol penuh tampil segera setelah upload atau rekam tab, sebelum evaluasi dimulai',
      'Auto-play senyap saat evaluasi berjalan (upload/analisis) dengan opsi unmute & scrub manual',
      'Object URL dibersihkan otomatis saat ganti video, hapus antrean, atau keluar halaman agar memori tetap ringan',
      'Timestamp [MM:SS] pada ringkasan, transkrip, dan temuan bisa diklik untuk seek ke video',
    ],
  },
  {
    version: '1.4.4',
    title: 'v1.4.4 — Blind Literal Audio Transcription & Modifier Guard',
    summary:
      'Penambahan aturan Blind Literal Audio Transcription pada SYSTEM_INSTRUCTION_V6 dan VOCAL_ISOLATION_INSTRUCTION untuk mencegah autokoreksi nominal rupiah mengikuti skrip.',
    highlights: [
      'Blind Literal Audio Transcription: wajib transkripsi angka persis sesuai audio tanpa autokoreksi dari skrip/judul',
      'Modifier & Math Guard: fokus akhiran angka ("lima puluh", "dua puluh", "lima ratus", "lima ribu") dan verifikasi lembar × pecahan terhadap transkrip literal',
    ],
  },
  {
    version: '1.4.3',
    title: 'v1.4.3 — Hardening Prompt Evaluasi (Audio, Oklusi, SLA & Sinkronisasi Output)',
    summary:
      'Penyempurnaan SYSTEM_INSTRUCTION_V6 untuk mencegah temuan palsu akibat oklusi/buffering, memverifikasi matematika pecahan, fleksibilitas edukasi SLA, pencocokan sheet Excel, dan sinkronisasi ketat whatsappLines.',
    highlights: [
      'Audio & Math Guard: verifikasi matematika pecahan uang dan toleransi suara nasabah pelan/off-camera',
      'Occlusion & Lag Guard: larangan menandai gestur terhalang tubuh nasabah atau buffering singkat sebagai cut',
      'Edukasi SLA & Sheet Matching: pengecualian edukasi di tengah/akhir transaksi serta pencocokan sheet QMS/NON QMS & WIC/Existing',
      'Strict Output Sync: whatsappLines wajib sinkron dengan findings/technicalStatus dan fallback nama dari filename/judul',
    ],
  },
  {
    version: '1.4.2',
    title: 'v1.4.2 — Aturan Bukti Postur Berdiri/Duduk Teller',
    summary:
      'Pencegahan temuan palsu "duduk" saat tubuh bagian bawah Teller tertutup meja counter tanpa bukti visual yang jelas.',
    highlights: [
      'Larangan menandai Teller "duduk" jika tubuh bawah/kursi terhalang meja counter tanpa bukti visual jelas',
      'Jika postur atas normal/tegak saat terhalang counter, postur berdiri dianggap patuh dan tidak dicatat sebagai kesalahan',
    ],
  },
  {
    version: '1.4.1',
    title: 'v1.4.1 — Verifikasi Ketat Nominal Transaksi Teller',
    summary:
      'Pengetatan aturan evaluasi untuk mendeteksi selisih nominal rupiah pada roleplay Teller agar tidak terlewat.',
    highlights: [
      'Cross-check wajib nominal rupiah (termasuk digit ribuan/puluhan ribu) antara nasabah, readback Teller, dan skrip/judul video',
      'Larangan keras output "Tidak ada revisi" jika terdapat kesalahan atau selisih nominal transaksi',
    ],
  },
  {
    version: '1.4.0',
    title: 'v1.4.0 — Akurasi Evaluasi, Player & Ekstensi',
    summary:
      'Perbaikan pengecekan nama peserta, peningkatan akurasi durasi video player, penghapusan fitur notifikasi, serta pembaruan Ekstensi Chrome.',
    highlights: [
      'Perbaikan pengecekan nama peserta agar lebih akurat sesuai data roleplay',
      'Peningkatan akurasi pembacaan & tampilan durasi pada video player',
      'Penghapusan fitur notifikasi pengingat agar antarmuka lebih ringkas',
      'Pembaruan paket & sinkronisasi Ekstensi Chrome',
    ],
  },
  {
    version: '1.3.1',
    title: 'v1.3.1 — Ekstensi Chrome Khusus Desktop',
    summary:
      'Penambahan paket download & panduan instalasi Ekstensi Chrome (One-Click Recorder & Floating AI) khusus tampilan desktop/laptop, serta tombol Read more untuk meringkas riwayat versi lama di Settings.',
    highlights: [
      'Banner & tombol download Ekstensi Chrome (.zip) khusus desktop di tab Input & Panduan',
      'Sinkronisasi otomatis skrip mingguan, model AI, dan API Key pribadi dari website ke ekstensi',
      'Tombol Read more di Riwayat Update Settings agar halaman tetap ringkas',
    ],
  },
  {
    version: '1.3.0',
    title: 'v1.3.0 — API Key Pribadi, Video 10 Menit & Push',
    summary:
      'Pemulihan input API Key Gemini pribadi (1 orang 1 kunci) beserta panduannya, perbaikan error upload/CORS (400 & Failed to fetch) untuk video durasi hingga 10 menit, optimasi mode Auto, serta dukungan Web Push & notifikasi APK.',
    highlights: [
      'Halaman awal & menu Settings untuk API Key Gemini pribadi (1 orang 1 kunci) + panduan aistudio.google.com/apikeys',
      'Jalur langsung browser-to-Gemini untuk API Key pribadi: bebas error 400 granularity, bebas Failed to fetch, dan bebas batas 4.5 MB',
      'Optimasi video 10 menit: mode Auto memilih Gemini 4 Hydrogen Cepat untuk video ≥7 menit agar cepat & JSON tidak terpotong',
      'Dukungan Web Push (PWA) & notifikasi native APK (Median/OneSignal) untuk pengingat Minggu 21.00 WIB',
    ],
  },
  {
    version: '1.2.0',
    title: 'v1.2.0 — Navigasi, Pengingat & Pengaturan',
    summary:
      'Penambahan Pop-up info update otomatis per versi, Bottom Navigation Bar (Evaluasi & Settings), notifikasi pengingat otomatis setiap Minggu pukul 21.00 (H-3 jam masa berlaku file panduan), sistem evaluasi AI server-side, dan pusat bantuan QA.',
    highlights: [
      'Bottom Navigation Bar (Evaluasi & Settings) ramah satu tangan di HP',
      'Notifikasi pengingat mingguan otomatis tiap Minggu pukul 21.00 WIB + tombol Tes Notifikasi',
      'Pemrosesan evaluasi Gemini AI terintegrasi di server dengan fallback model otomatis',
      'Pop-up info update ("What\'s New") otomatis 1x setiap ada versi baru',
      'Pusat bantuan & kontak langsung QA (Fatar Dhani Muhasibi) via WhatsApp',
    ],
  },
  {
    version: '1.1.0',
    title: 'v1.1.0 — Pembaruan Kriteria & Stabilitas',
    summary:
      'Penyesuaian sapaan nasabah sesuai gender (Bapak/Ibu/Mas/Mbak), fleksibilitas penyebutan KTP dan info antrean, pemisahan tab hasil analisis, penyaringan suara latar (adzan), serta sistem auto-fallback multi-model AI.',
    highlights: [
      'Antrean multi-video (maks. 5 video) dengan wadah tab hasil terpisah per video',
      'Mode Auto pemilihan model AI + fallback otomatis anti-traffic (429/503)',
      'Filter Fokus Suara Peserta (saring suara adzan & kebisingan latar) + lip-sync',
    ],
  },
  {
    version: '1.0.0',
    title: 'v1.0.0 — Rilis Perdana',
    summary:
      'Peluncuran fitur evaluasi video roleplay berbasis skrip Excel/PDF, transkrip otomatis, pengecekan dialog/gestur/SLA, dan generator ringkasan siap kirim WhatsApp.',
    highlights: [
      'Upload multi-file panduan (.xlsx, .xls, .pdf, .docx) dengan reset otomatis tiap Senin',
      'Transkrip lengkap bertimestamp, catatan ketidaksesuaian, dan copy ringkasan WhatsApp',
    ],
  },
];
