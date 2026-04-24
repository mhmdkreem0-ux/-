# نشر مشروع Rawasi على Vercel + Neon

## الملفات المعدلة

| الملف | المسار في المشروع | التعديل |
|-------|------------------|---------|
| `app.ts` | `artifacts/api-server/src/app.ts` | إصلاح أنواع TypeScript لـ pino-http |
| `objectStorage.ts` | `artifacts/api-server/src/lib/objectStorage.ts` | دعم Vercel Blob + Replit GCS |
| `storage.ts` | `artifacts/api-server/src/routes/storage.ts` | تحديث لاستخدام الـ abstraction الجديد |
| `package.json` | `artifacts/api-server/package.json` | إضافة `@vercel/blob` |
| `vercel.json` | (جذر المشروع) | إعداد النشر على Vercel |

---

## خطوات النشر

### 1. متغيرات البيئة على Vercel

أضف هذه المتغيرات في لوحة Vercel → Settings → Environment Variables:

```
DATABASE_URL=postgresql://...  # رابط Neon
SESSION_SECRET=...             # سر عشوائي طويل
JWT_SECRET=...                 # سر JWT (يمكن نفس SESSION_SECRET)
STORAGE_PROVIDER=vercel        # يفعّل Vercel Blob
BLOB_READ_WRITE_TOKEN=...      # من Vercel Blob dashboard
PUBLIC_BLOB_BASE_URL=...       # رابط base لـ Vercel Blob
NODE_ENV=production
PORT=8080
```

### 2. إعداد Neon

في Neon dashboard:
- أنشئ database جديد
- انسخ Connection String وضعه في `DATABASE_URL`
- شغّل الـ migrations: `cd lib/db && pnpm drizzle-kit push`

### 3. إعداد Vercel Blob (للصور)

```bash
vercel blob enable
```
ثم انسخ الـ token من Dashboard → Storage → Blob.

### 4. Seed قاعدة البيانات

بعد النشر الأول:
```bash
vercel env pull .env.local
cd artifacts/api-server && pnpm exec tsx src/seed.ts
```

---

## ملاحظات مهمة

### بديل Vercel Blob للصور
الكود الجديد في `objectStorage.ts` يعمل بالطريقتين:
- **على Replit**: يستخدم Google Cloud Storage عبر الـ sidecar كما كان
- **على Vercel**: يحول المسارات إلى Vercel Blob URLs

عند رفع صورة من الـ frontend، استخدم:
```
POST /api/storage/uploads/request-url
→ يعيد uploadURL للـ PUT المباشر
```

### إصلاح TS2349 وTS7006
المشكلة كانت في `pino-http` serializers التي لم تكن تحدد أنواع الـ parameters.
تم الإصلاح بإضافة type annotations صريحة للـ `req` و `res` في serializers.

### vercel.json
إذا كان مشروعك SPA + API في نفس الـ repo، تأكد أن:
```json
"rewrites": [
  { "source": "/api/(.*)", "destination": "..." },
  { "source": "/(.*)", "destination": "/index.html" }
]
```
