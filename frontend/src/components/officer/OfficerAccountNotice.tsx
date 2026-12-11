import { useEffect, useState } from 'react';
import { Building2, MapPin, ShieldAlert, UserCog } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { routingService } from '@/services/routingService';
import { wardService } from '@/services/wardService';
import type { Department, UserProfile, Ward, Zone } from '@/types';

interface OfficerAccountNoticeProps {
  profile: UserProfile | null;
}

/**
 * Shown on Officer routes when the signed-in officer lacks an active `officers` mapping.
 * Prevents rendering an empty or unrestricted dashboard without verified department/ward scope.
 */
export function OfficerAccountNotice({ profile }: OfficerAccountNoticeProps) {
  const isDeactivated = Boolean(profile?.officer && profile.officer.is_active === false);

  return (
    <Card className="border-amber-200 bg-amber-50/70" role="alert">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-amber-950">
          <ShieldAlert className="h-5 w-5 text-amber-700" />
          {isDeactivated
            ? 'Officer Assignment Deactivated'
            : 'Officer Account Mapping Required'}
        </CardTitle>
        <CardDescription className="text-amber-900">
          {isDeactivated
            ? 'Your field officer record is currently marked inactive by an administrator, so complaint access is suspended.'
            : 'Your account has the verified Officer role, but no active Department, Zone, or Ward mapping was found in the officers directory.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-amber-950">
        <div className="rounded-lg border border-amber-200 bg-white/80 p-3 text-xs">
          <p>
            <span className="font-semibold">Signed-in Account:</span>{' '}
            {profile?.email || 'Authenticated user'}
          </p>
          <p className="mt-1">
            <span className="font-semibold">Required Action:</span> Ask a system administrator to
            map your account in <strong>Admin → Users &amp; Officers</strong> with an active
            department, zone, designation, and permitted ward scope, then refresh this page.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

interface OfficerScopeBannerProps {
  profile: UserProfile;
}

/**
 * Displays the authenticated officer's verified database department, zone, ward, and designation.
 */
export function OfficerScopeBanner({ profile }: OfficerScopeBannerProps) {
  const officer = profile.officer;
  const [dept, setDept] = useState<Department | null>(null);
  const [zone, setZone] = useState<Zone | null>(null);
  const [ward, setWard] = useState<Ward | null>(null);

  useEffect(() => {
    if (!officer) return;
    let active = true;

    const loadScopeLabels = async () => {
      try {
        const [deptRes, zoneRes, wardRes] = await Promise.all([
          routingService.listDepartments?.() ?? Promise.resolve({ data: null, error: null }),
          wardService.listZones?.() ?? Promise.resolve({ data: null, error: null }),
          wardService.listWards?.() ?? Promise.resolve({ data: null, error: null }),
        ]);
        if (!active) return;

        setDept((deptRes.data ?? []).find((d) => d.id === officer.department_id) ?? null);
        setZone((zoneRes.data ?? []).find((z) => z.id === officer.zone_id) ?? null);
        setWard(
          officer.ward_id
            ? ((wardRes.data ?? []).find((w) => w.id === officer.ward_id) ?? null)
            : null,
        );
      } catch {
        // Non-blocking: banner still renders designation & availability from verified officer profile
      }
    };

    void loadScopeLabels();
    return () => {
      active = false;
    };
  }, [officer]);

  if (!officer) return null;

  return (
    <Card className="border-slate-200 bg-slate-50/70">
      <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3.5 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-slate-700">
          <span className="inline-flex items-center gap-1.5 font-semibold text-navy-900">
            <UserCog className="h-4 w-4 text-teal-600" />
            {officer.designation}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Building2 className="h-3.5 w-3.5 text-slate-500" />
            {dept ? `${dept.department_name} (${dept.department_code})` : 'Mapped Department'}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5 text-slate-500" />
            {zone ? `${zone.zone_name} (${zone.zone_code})` : 'Mapped Zone'}
            {' • '}
            {officer.ward_id
              ? ward
                ? `${ward.ward_number} — ${ward.ward_name}`
                : 'Assigned Ward'
              : 'All Wards in Zone'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={officer.is_active ? 'teal' : 'danger'}>
            {officer.is_active ? 'Active Officer' : 'Inactive'}
          </Badge>
          <Badge variant="default" className="capitalize">
            {officer.availability_status.replace('_', ' ')}
          </Badge>
        </div>
      </CardContent>
    </Card>
  );
}
