// الإعداد الوحيد الذي تغيّره: رابط تطبيق الويب (Apps Script) بعد النشر.
window.EXAM_CONFIG = {
  API_URL: "https://script.google.com/macros/s/AKfycbw5_INgo6nMKpBvdGlNyPwqG6U8nXtVMZ8j4MZxMrqMpZ3i3zUfa6ShNAtfprUfVBN8/exec",
  PYODIDE_URL: "https://cdn.jsdelivr.net/pyodide/v0.29.5/full/",
  RUN_TIMEOUT_MS: 5000,          // أقصى وقت لتشغيل كود الطالب في المتصفح
  SERVER_SAVE_EVERY_MS: 120000   // حفظ نسخة احتياطية على السيرفر كل دقيقتين
};
