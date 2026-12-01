# SmartCivic AI — AI-Based Smart Complaint Management & Automated Department Routing System

## Phase 1: Project Foundation & Architecture

### Repository Structure
```text
D:\scs\
├── frontend/                   # React + Vite + TypeScript + Tailwind CSS + shadcn/ui
│   ├── src/
│   │   ├── components/
│   │   │   ├── common/         # LoadingState, EmptyState, ErrorState, PageHeader, StatusBadge, ConfigurationNotice
│   │   │   ├── guards/         # ProtectedRoute, RoleGuard, PublicOnlyRoute
│   │   │   ├── layout/         # AppShell, Sidebar, TopNav, PublicLayout
│   │   │   └── ui/             # Reusable UI primitives (Button, Card, Badge, Input, Label, Skeleton)
│   │   ├── contexts/           # AuthContext (Supabase session & role profile)
│   │   ├── hooks/              # Shared hooks (useAsyncQuery)
│   │   ├── lib/                # supabase.ts, api.ts, constants.ts, utils.ts
│   │   ├── pages/
│   │   │   ├── public/         # LandingPage, LoginPage, RegisterPage, UnauthorizedPage, NotFoundPage
│   │   │   ├── citizen/        # CitizenHomePage, SubmitComplaintPage, MyComplaintsPage, CitizenMapPage
│   │   │   ├── officer/        # OfficerDashboardPage, OfficerQueuePage, OfficerMapPage
│   │   │   ├── department/     # DepartmentDashboardPage, DepartmentComplaintsPage, DepartmentAnalyticsPage
│   │   │   ├── admin/          # AdminDashboardPage, AdminDepartmentsPage, AdminWardsPage, AdminUsersPage, AdminAnalyticsPage
│   │   │   └── shared/         # ProfilePage, NotificationsPage
│   │   ├── services/           # authService, complaintService, aiAnalysisService, routingService, wardService, duplicateService, notificationService, analyticsService
│   │   └── types/              # Shared TypeScript interfaces
│   └── .env.example
├── ai-service/                 # Python FastAPI service
│   ├── app/
│   │   ├── api/routes/         # health.py, complaints.py
│   │   ├── core/               # config.py
│   │   ├── schemas/            # Pydantic models
│   │   ├── services/           # analysis_service.py, routing_service.py, ward_service.py, duplicate_service.py
│   │   └── main.py
│   ├── requirements.txt
│   └── .env.example
└── supabase/                   # Reserved for database migrations, RLS policies, and edge functions
```

### Environment Variables
1. **Frontend** (`frontend/.env`, copied from `frontend/.env.example`):
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `VITE_AI_SERVICE_URL` (default `http://localhost:8000`)
   - **Never** place `SUPABASE_SERVICE_ROLE_KEY` in `frontend/`.
2. **AI Service** (`ai-service/.env`, copied from `ai-service/.env.example`):
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY` / `GEMINI_API_KEY`

### Running Locally
- **Frontend**:
  ```powershell
  cd D:\scs\frontend
  npm run dev
  ```
- **FastAPI AI Service**:
  ```powershell
  cd D:\scs\ai-service
  .\.venv\Scripts\uvicorn.exe app.main:app --reload --port 8000
  ```
