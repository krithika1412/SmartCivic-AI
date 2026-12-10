# SmartCivic AI — Production Deployment Guide

This guide prepares SmartCivic AI for deployment across **Vercel** (React + Vite frontend), **Render** (Python FastAPI AI backend, with Docker option), and **Supabase** (PostgreSQL, Auth, Storage, and Realtime).

> **Deployment Status Note:** Deployment configurations and environment templates are prepared in this repository, and local builds/unit suites have been verified. Live deployment to external Vercel, Render, and Supabase accounts has **not** yet been executed from this local workspace.

---

## 1. Frontend Deployment Instructions (Vercel)

1. Push the repository to GitHub (see Section 5).
2. Log in to **Vercel** → **Add New Project** → import the repository.
3. Configure Project Settings:
   - **Root Directory:** `frontend`
   - **Framework Preset:** `Vite` (configured in [vercel.json](file:///D:/scs/frontend/vercel.json))
   - **Build Command:** `npm run build` (`tsc -b && vite build`)
   - **Output Directory:** `dist`
4. Add Environment Variables (Preview & Production):
   - `VITE_SUPABASE_URL` = your Supabase project URL (`https://<project-ref>.supabase.co`)
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = your Supabase public anon/publishable key *(backward-compatible alias `VITE_SUPABASE_ANON_KEY` is also supported)*
   - `VITE_AI_API_URL` = your live Render AI service HTTPS URL (`https://<your-render-service>.onrender.com`) *(backward-compatible alias `VITE_AI_SERVICE_URL` is also supported)*
5. Click **Deploy** and verify the live Vercel URL (e.g., `https://smartcivic-ai.vercel.app`). SPA route rewrites (`/citizen`, `/officer`, `/admin`, `/reset-password`) and security headers are pre-configured in [vercel.json](file:///D:/scs/frontend/vercel.json).

---

## 2. AI Service Deployment Instructions (Render / Docker)

### Option A: Render Blueprint (`render.yaml`)
1. Log in to **Render** → **New +** → **Blueprint** (or **Web Service**) and select your GitHub repository.
2. Render automatically reads [render.yaml](file:///D:/scs/render.yaml) and [ai-service/.python-version](file:///D:/scs/ai-service/.python-version):
   - **Root Directory:** `ai-service`
   - **Runtime:** Python `3.11.11` (`PYTHON_VERSION=3.11.11`)
   - **Build Command:** `pip install --upgrade pip && pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - **Health Check Path:** `/health` (served by [health.py](file:///D:/scs/ai-service/app/api/routes/health.py))
3. Set private environment variables in the Render dashboard (`sync: false`):
   - `SUPABASE_URL` = `https://<project-ref>.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY` = server-only Supabase Service Role key *(never put this in Vercel)*
   - `ALLOWED_ORIGINS` = `https://<your-vercel-app>.vercel.app` *(exact production Vercel origin; comma-separated for custom domains, trailing slashes are normalized automatically)*
   - `ALLOWED_ORIGIN_REGEX` = *(optional, e.g. `https://.*\.vercel\.app` to permit Vercel preview URLs)*
   - `MODEL_PATH` = `app/ml/artifacts/civic_tfidf_model.joblib`
   - `APP_ENV` = `production`
4. Deploy and verify `GET https://<your-render-service>.onrender.com/health` returns `"status": "ok"` and `"supabase_backend": "connected_config"`.

### Option B: Docker Compatible Platforms (Railway, Fly.io, Cloud Run, Render Docker)
Build and run from [Dockerfile](file:///D:/scs/ai-service/Dockerfile):
```bash
cd ai-service
docker build -t smartcivic-ai-service .
docker run -p 8000:8000 --env-file .env smartcivic-ai-service
```

---

## 3. Supabase Setup Instructions

1. Create a new production **Supabase** project.
2. **Database Migrations (`0001`–`0014`):**
   - Run every `.sql` file inside `supabase/migrations/` in chronological order (`202612010001` through `202612010014`) via `supabase db push` or the Supabase Dashboard **SQL Editor**.
   - Optionally load baseline municipal zones, wards, departments, and categories from [seed.sql](file:///D:/scs/supabase/seed.sql).
   - Run [verify_schema.sql](file:///D:/scs/supabase/verify_schema.sql) and verify all **26 tables** exist with `rls_enabled = true`, `complaint-media` bucket is private (`public = false`, 10 MB file size limit, allowed MIME types `image/jpeg`, `image/png`, `image/webp`, `video/mp4`, `application/pdf`), and Realtime covers `complaints`, `complaint_history`, and `notifications`.
3. **Authentication Settings (Supabase Dashboard → Authentication → URL Configuration):**
   - **Site URL:** `https://<your-vercel-app>.vercel.app`
   - **Redirect URLs:**
     - `https://<your-vercel-app>.vercel.app/login`
     - `https://<your-vercel-app>.vercel.app/reset-password`
     - `http://localhost:5173/**` *(for local development only; remove if locking down strictly to prod)*
   - Keep **Confirm email** enabled in **Authentication → Providers → Email**.
4. **Provision Initial Verified Admin Account:**
   - Register a user through Supabase Auth / `/register`, then promote that account strictly in SQL Editor (`UPDATE public.users SET role = 'admin' WHERE email = '<admin-email>';`). Never promote via client metadata.
5. **Realtime:** Confirm **Database → Publications → `supabase_realtime`** includes `public.complaints`, `public.complaint_history`, and `public.notifications`.

---

## 4. Environment Variable Checklist

Copy [frontend/.env.example](file:///D:/scs/frontend/.env.example) and [ai-service/.env.example](file:///D:/scs/ai-service/.env.example) locally as `.env` (git-ignored) and set production values strictly in platform dashboards:

### Frontend (Vercel)
- [ ] `VITE_SUPABASE_URL` — Public project HTTPS URL
- [ ] `VITE_SUPABASE_PUBLISHABLE_KEY` — Public anon/publishable key only
- [ ] `VITE_AI_API_URL` — Production Render AI service HTTPS URL (`https://...`)
- [ ] Verified `SUPABASE_SERVICE_ROLE_KEY` is **NOT** present anywhere in frontend env vars

### AI Backend (Render)
- [ ] `SUPABASE_URL` — Project HTTPS URL
- [ ] `SUPABASE_SERVICE_ROLE_KEY` — Server-only secret key
- [ ] `MODEL_PATH` — `app/ml/artifacts/civic_tfidf_model.joblib`
- [ ] `ALLOWED_ORIGINS` — Exact HTTPS origin(s) of your deployed Vercel frontend
- [ ] `APP_ENV` — `production`
- [ ] `SLA_MONITOR_ENABLED` — `true`
- [ ] Optional: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL` (for email SLA alerts)

---

## 5. GitHub Repository Setup

1. Ensure `.env`, `.env.local`, `.env.*.local`, `.venv/`, `node_modules/`, and `dist/` remain listed in [.gitignore](file:///D:/scs/.gitignore).
2. Run a pre-push secret scan (`git status`, `git diff`) to verify zero live Supabase keys, passwords, or `.env` files are staged.
3. Push the workspace to GitHub (`main` branch), enable GitHub **Secret scanning** + **Push protection**, and protect `main` with pull-request status checks (`npm run build`, `npm test`, `python -m unittest`).

---

## 6. Post-Deploy Production Testing Checklist

Run these checks immediately after deploying Supabase + Render + Vercel:
- [ ] **Health Check:** `GET https://<render-url>/health` returns HTTP `200`, `"status": "ok"`, and `"supabase_backend": "connected_config"`.
- [ ] **CORS Preflight:** Browser requests from `https://<vercel-url>` succeed without CORS console errors, while unapproved origins are rejected.
- [ ] **Citizen Auth & Signup:** Register new citizen on Vercel app, confirm email, sign in, verify redirection to `/citizen`, and confirm `public.users.role = 'citizen'`.
- [ ] **Media Upload & Signed URLs:** Submit a complaint with a JPEG/PNG photo; confirm `complaint-media` upload succeeds and out-of-scope accounts receive access denied when fetching another ward's media.
- [ ] **AI Triage & Deterministic Routing:** Submit a complaint with GPS coordinates; verify `/api/v1/complaints/{id}/process` populates `category`, `ai_severity`, `ai_model_version`, `ai_inference_logs`, `routing_history`, and assigns an available ward officer.
- [ ] **Realtime Notifications:** Update complaint status as Officer and verify live notification receipt on the Citizen portal.
- [ ] **Admin Analytics & GIS:** Verify `/admin/wards` loads GeoJSON polygons, `/admin/analytics` exports CSV/PDF, and `/admin/ai-settings` updates thresholds cleanly.

---

## 7. Known Limitations

1. **Render Free Tier Cold Starts & Scheduler Uptime:** Free web services spin down after inactivity (~15 min), delaying the first AI request by ~30–50s and pausing the in-process `asyncio` SLA monitor loop while idle. Use a paid always-on instance or an external scheduled cron hitting authenticated `POST /api/v1/admin/sla/run-sweep` for strict SLA SLA sweep intervals.
2. **Ephemeral Filesystem on Render:** If `MODEL_PATH` points to local disk on Render without a persistent disk mount, retraining or custom model artifacts written at runtime reset on redeploy; keep pre-trained artifacts committed or mount persistent storage / object storage.
3. **In-Memory Rate Limiter Scope:** `SlidingWindowRateLimiter` tracks buckets in process memory per worker; horizontally scaled replicas require shared Redis or upstream edge rate limiting.
4. **Geocoding Rate Limits:** Browser address search/reverse geocoding calls public OpenStreetMap Nominatim directly from client browsers, which enforces public usage throttling under heavy concurrent load.
