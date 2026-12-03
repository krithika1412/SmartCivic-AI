import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Building2,
  CheckCircle2,
  Cpu,
  FileText,
  MapPin,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ConfigurationNotice } from '@/components/common/ConfigurationNotice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { ROLE_HOME_ROUTE } from '@/lib/constants';
import { aiAnalysisService } from '@/services/aiAnalysisService';
import type { AIServiceHealth } from '@/types';

const PORTAL_CARDS = [
  {
    title: 'Citizen Portal',
    description: 'Submit civic grievances with geolocation, track real-time resolution, and inspect ward status.',
    icon: Users,
  },
  {
    title: 'Officer Dashboard',
    description: 'Manage assigned field tickets, update inspection progress, and log resolution evidence.',
    icon: FileText,
  },
  {
    title: 'Department Console',
    description: 'Monitor department SLAs, balance officer workloads, and oversee incoming AI-routed cases.',
    icon: Building2,
  },
  {
    title: 'Admin Control Center',
    description: 'Configure municipal departments, ward boundaries, role access, and citywide analytics.',
    icon: ShieldCheck,
  },
];

export function LandingPage() {
  const { session, profile, isConfigured } = useAuth();
  const [aiHealth, setAiHealth] = useState<AIServiceHealth | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [checkingAi, setCheckingAi] = useState(true);

  useEffect(() => {
    let active = true;
    const check = async () => {
      setCheckingAi(true);
      const res = await aiAnalysisService.checkHealth();
      if (!active) return;
      setAiHealth(res.data);
      setAiError(res.error);
      setCheckingAi(false);
    };
    void check();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <ConfigurationNotice />

      {/* Hero Section */}
      <section className="rounded-2xl bg-navy-900 px-6 py-12 text-white shadow-sm sm:px-10 lg:py-16">
        <div className="max-w-3xl space-y-5">
          <Badge variant="teal" className="border-teal-400/30 bg-teal-500/15 text-teal-200">
            SmartCivic AI Platform — Foundation Architecture
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl lg:text-5xl">
            AI-Based Smart Complaint Management &amp; Automated Department Routing
          </h1>
          <p className="text-base text-slate-300 sm:text-lg">
            A unified municipal operations platform connecting citizens, field officers, department
            heads, and administrators with automated NLP triage, ward mapping, and duplicate detection.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            {session && profile ? (
              <Link to={ROLE_HOME_ROUTE[profile.role]}>
                <Button variant="accent" size="lg">
                  Open {profile.role.replace('_', ' ')} Dashboard
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
            ) : (
              <>
                <Link to="/login">
                  <Button variant="accent" size="lg">
                    Sign In to Portal
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>
                <Link to="/register">
                  <Button
                    variant="outline"
                    size="lg"
                    className="border-white/25 bg-white/10 text-white hover:bg-white/20"
                  >
                    Register as Citizen
                  </Button>
                </Link>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Live Infrastructure Diagnostics */}
      <section className="mt-8 grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <div>
              <CardTitle>Supabase Backend Status</CardTitle>
              <CardDescription>Auth, PostgreSQL, Storage &amp; Realtime</CardDescription>
            </div>
            <Activity className="h-5 w-5 text-navy-700" />
          </CardHeader>
          <CardContent className="pt-2">
            {isConfigured ? (
              <div className="flex items-center gap-2 text-sm text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                <span>Client configured via environment variables</span>
              </div>
            ) : (
              <p className="text-sm text-amber-700">
                Awaiting <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">VITE_SUPABASE_URL</code> and{' '}
                <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">VITE_SUPABASE_PUBLISHABLE_KEY</code> in{' '}
                <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">frontend/.env</code>.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <div>
              <CardTitle>Python FastAPI AI Service</CardTitle>
              <CardDescription>NLP Analysis, Routing, Ward GIS &amp; Deduplication</CardDescription>
            </div>
            <Cpu className="h-5 w-5 text-teal-600" />
          </CardHeader>
          <CardContent className="pt-2">
            {checkingAi ? (
              <p className="text-sm text-slate-500">Checking FastAPI service health...</p>
            ) : aiHealth ? (
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>
                    Connected ({aiHealth.service} — {aiHealth.environment})
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-600">
                Not reachable ({aiError ?? 'offline'}). Start the service with{' '}
                <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">uvicorn app.main:app --reload</code>.
              </p>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Role Portals Overview */}
      <section className="mt-10">
        <div className="mb-5 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-navy-900">Role-Based Municipal Portals</h2>
            <p className="text-sm text-slate-600">
              Dedicated interfaces protected by Supabase session authentication and role route guards.
            </p>
          </div>
          <Badge variant="navy" className="hidden sm:inline-flex">
            <MapPin className="h-3.5 w-3.5" />
            4 Core Portals
          </Badge>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PORTAL_CARDS.map((portal) => {
            const Icon = portal.icon;
            return (
              <Card key={portal.title}>
                <CardHeader>
                  <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-lg bg-navy-50 text-navy-800">
                    <Icon className="h-5 w-5 text-teal-600" />
                  </div>
                  <CardTitle>{portal.title}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-slate-600">{portal.description}</p>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>
    </div>
  );
}
