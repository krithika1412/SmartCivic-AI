import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { KeyRound, Layers, Power, RefreshCw, Search, ShieldCheck, UserCog, UserPlus, Users, X } from 'lucide-react';
import { toast } from 'sonner';
import { BulkOfficerProvisionCard } from '@/components/admin/BulkOfficerProvisionCard';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { ROLE_LABELS } from '@/lib/constants';
import { adminService, type AdminUserDirectoryRow } from '@/services/adminService';
import { routingService } from '@/services/routingService';
import { wardService } from '@/services/wardService';
import type { Department, UserRole, Ward, Zone } from '@/types';

const ALL_ROLES: UserRole[] = ['citizen', 'officer', 'department_head', 'supervisor', 'admin'];
const STAFF_ROLES: UserRole[] = ['officer', 'department_head', 'supervisor'];

interface AdminDirectoryData {
  users: AdminUserDirectoryRow[];
  departments: Department[];
  zones: Zone[];
  wards: Ward[];
  workloadByOfficerId: Record<string, number>;
}

async function fetchDirectoryData() {
  const [usersRes, deptRes, zoneRes, wardRes, workloadRes] = await Promise.all([
    adminService.listUsersWithOfficers(),
    routingService.listDepartments(),
    wardService.listZones(),
    wardService.listWards(),
    routingService.listOfficerWorkloads(),
  ]);

  const error = usersRes.error || deptRes.error || zoneRes.error || wardRes.error;
  if (error) {
    return { data: null, error };
  }

  const workloadByOfficerId: Record<string, number> = {};
  for (const w of workloadRes.data ?? []) {
    workloadByOfficerId[w.officer.id] = w.openComplaintsCount;
  }

  return {
    data: {
      users: usersRes.data ?? [],
      departments: deptRes.data ?? [],
      zones: zoneRes.data ?? [],
      wards: wardRes.data ?? [],
      workloadByOfficerId,
    } satisfies AdminDirectoryData,
    error: null,
  };
}

export function AdminUsersPage() {
  const { session, profile } = useAuth();
  const query = useCallback(() => fetchDirectoryData(), []);
  const { data, error, isLoading, refetch } = useAsyncQuery(query);

  const users = useMemo(() => data?.users ?? [], [data?.users]);
  const departments = useMemo(() => data?.departments ?? [], [data?.departments]);
  const zones = useMemo(() => data?.zones ?? [], [data?.zones]);
  const wards = useMemo(() => data?.wards ?? [], [data?.wards]);
  const workloadByOfficerId = useMemo(
    () => data?.workloadByOfficerId ?? {},
    [data?.workloadByOfficerId],
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [confirmToggleUser, setConfirmToggleUser] = useState<AdminUserDirectoryRow | null>(null);
  const [confirmResetUser, setConfirmResetUser] = useState<AdminUserDirectoryRow | null>(null);
  const [isConfirmBusy, setIsConfirmBusy] = useState(false);

  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const zoneMap = useMemo(() => new Map(zones.map((z) => [z.id, z])), [zones]);
  const wardMap = useMemo(() => new Map(wards.map((w) => [w.id, w])), [wards]);
  const supervisorCandidates = useMemo(
    () => users.filter((u) => u.role === 'supervisor' || u.role === 'department_head'),
    [users],
  );

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false;
      if (q) {
        const matchName = u.full_name.toLowerCase().includes(q);
        const matchEmail = u.email.toLowerCase().includes(q);
        const matchDesig = (u.officer?.designation ?? '').toLowerCase().includes(q);
        if (!matchName && !matchEmail && !matchDesig) return false;
      }
      return true;
    });
  }, [users, searchQuery, roleFilter]);

  // Edit existing user role & staff scope state
  const [editingUser, setEditingUser] = useState<AdminUserDirectoryRow | null>(null);
  const [editRole, setEditRole] = useState<UserRole>('citizen');
  const [editDeptId, setEditDeptId] = useState('');
  const [editZoneId, setEditZoneId] = useState('');
  const [editWardId, setEditWardId] = useState('');
  const [editDesignation, setEditDesignation] = useState('');
  const [editSupervisorId, setEditSupervisorId] = useState('');
  const [editIsActive, setEditIsActive] = useState(true);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Create new staff account state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newFullName, setNewFullName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('officer');
  const [newDeptId, setNewDeptId] = useState('');
  const [newZoneId, setNewZoneId] = useState('');
  const [newWardId, setNewWardId] = useState('');
  const [newDesignation, setNewDesignation] = useState('');
  const [newSupervisorId, setNewSupervisorId] = useState('');
  const [isCreatingStaff, setIsCreatingStaff] = useState(false);
  const [showBulkProvision, setShowBulkProvision] = useState(false);

  const openEditModal = (user: AdminUserDirectoryRow) => {
    setEditingUser(user);
    setEditRole(user.role);
    setEditDeptId(
      user.role === 'supervisor'
        ? (user.officer?.department_id ?? '')
        : (user.officer?.department_id ?? departments[0]?.id ?? ''),
    );
    setEditZoneId(user.officer?.zone_id ?? zones[0]?.id ?? '');
    setEditWardId(user.officer?.ward_id ?? '');
    setEditDesignation(user.officer?.designation ?? '');
    setEditSupervisorId(user.officer?.escalation_supervisor_id ?? '');
    setEditIsActive(user.officer?.is_active ?? true);
  };

  const handleSaveRoleAndScope = async (event: FormEvent) => {
    event.preventDefault();
    if (!editingUser) return;

    if (editingUser.id === profile?.id && editRole !== 'admin') {
      toast.error('You cannot remove your own Administrator role while signed in.');
      return;
    }

    setIsSavingEdit(true);
    const res = await adminService.updateUserRoleAndScope({
      userId: editingUser.id,
      role: editRole,
      departmentId: editDeptId || null,
      zoneId: editZoneId || null,
      wardId: editWardId || null,
      designation: editDesignation || null,
      escalationSupervisorId: editSupervisorId || null,
      isActive: editIsActive,
    });
    setIsSavingEdit(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    toast.success(`Updated role and municipal assignment for ${editingUser.full_name}`);
    setEditingUser(null);
    refetch();
  };

  const handleCreateStaff = async (event: FormEvent) => {
    event.preventDefault();
    if (!session?.access_token) {
      toast.error('Active admin session token is required.');
      return;
    }
    if (newPassword.length < 8) {
      toast.error('Temporary password must be at least 8 characters.');
      return;
    }
    const requiresDept = newRole === 'officer' || newRole === 'department_head';
    if (
      STAFF_ROLES.includes(newRole) &&
      (!newZoneId || !newDesignation.trim() || (requiresDept && !newDeptId))
    ) {
      toast.error(
        newRole === 'supervisor'
          ? 'Zone Supervisors require Zone and Designation.'
          : 'Officers and Department Heads require Department, Zone, and Designation.',
      );
      return;
    }

    setIsCreatingStaff(true);
    const res = await adminService.createStaffAccount(
      {
        fullName: newFullName,
        email: newEmail,
        phone: newPhone || undefined,
        password: newPassword,
        role: newRole,
        departmentId: newDeptId || undefined,
        zoneId: newZoneId || undefined,
        wardId: newWardId || undefined,
        designation: newDesignation || undefined,
        escalationSupervisorId: newSupervisorId || undefined,
      },
      session.access_token,
    );
    setIsCreatingStaff(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Failed to provision staff account.');
      return;
    }

    toast.success(res.data.message);
    setShowCreateForm(false);
    setNewFullName('');
    setNewEmail('');
    setNewPhone('');
    setNewPassword('');
    setNewDesignation('');
    refetch();
  };

  const handleToggleOfficerConfirm = async () => {
    if (!confirmToggleUser?.officer) return;
    setIsConfirmBusy(true);
    const nextActive = !confirmToggleUser.officer.is_active;
    const res = await adminService.toggleOfficerActive(confirmToggleUser.id, nextActive);
    setIsConfirmBusy(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(
      `${confirmToggleUser.full_name} officer profile ${nextActive ? 'activated' : 'deactivated'}.`,
    );
    setConfirmToggleUser(null);
    refetch();
  };

  const handleResetAccessConfirm = async () => {
    if (!confirmResetUser || !session?.access_token) return;
    setIsConfirmBusy(true);
    const res = await adminService.resetUserAccess(confirmResetUser.id, session.access_token);
    setIsConfirmBusy(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Failed to reset access.');
      return;
    }
    toast.success(res.data.message);
    setConfirmResetUser(null);
  };

  const filteredEditWards = useMemo(
    () => (editZoneId ? wards.filter((w) => w.zone_id === editZoneId) : wards),
    [wards, editZoneId],
  );

  const filteredCreateWards = useMemo(
    () => (newZoneId ? wards.filter((w) => w.zone_id === newZoneId) : wards),
    [wards, newZoneId],
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="User & Role Access Control"
        description="Approve staff accounts, assign municipal roles, departments, wards, zones, and designations."
        badge={<Badge variant="navy">Admin Security</Badge>}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={refetch}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowBulkProvision((prev) => !prev)}
            >
              <Layers className="h-4 w-4" />
              {showBulkProvision ? 'Close Bulk Matrix' : 'Bulk Provision Officers'}
            </Button>
            <Button
              variant="accent"
              size="sm"
              onClick={() => {
                setNewDeptId((prev) =>
                  newRole === 'supervisor' ? '' : prev || departments[0]?.id || '',
                );
                setNewZoneId((prev) => prev || zones[0]?.id || '');
                setShowCreateForm((prev) => !prev);
              }}
            >
              <UserPlus className="h-4 w-4" />
              {showCreateForm ? 'Close Provisioning' : 'Create Staff Account'}
            </Button>
          </>
        }
      />

      {showBulkProvision ? (
        <BulkOfficerProvisionCard
          accessToken={session?.access_token}
          onProvisioned={refetch}
          onClose={() => setShowBulkProvision(false)}
        />
      ) : null}

      {showCreateForm ? (
        <Card className="border-teal-200">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Provision Verified Staff Account</CardTitle>
                <CardDescription>
                  Creates an email-confirmed Supabase user and assigns role &amp; officer scope via
                  the FastAPI Admin endpoint.
                </CardDescription>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setShowCreateForm(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateStaff} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="staff-name">Full Name</Label>
                <Input
                  id="staff-name"
                  value={newFullName}
                  onChange={(e) => setNewFullName(e.target.value)}
                  placeholder="Officer full name"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="staff-email">Official Email</Label>
                <Input
                  id="staff-email"
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="officer@municipality.gov"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="staff-phone">Phone (Optional)</Label>
                <Input
                  id="staff-phone"
                  type="tel"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="+1-555-0199"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="staff-password">Temporary Password</Label>
                <Input
                  id="staff-password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min 8 characters"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="staff-role">Assigned Role</Label>
                <select
                  id="staff-role"
                  value={newRole}
                  onChange={(e) => {
                    const nextRole = e.target.value as UserRole;
                    setNewRole(nextRole);
                    if (nextRole === 'supervisor') {
                      setNewDeptId('');
                    } else if (nextRole === 'officer' || nextRole === 'department_head') {
                      setNewDeptId((prev) => prev || departments[0]?.id || '');
                    }
                  }}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                >
                  {ALL_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </div>

              {STAFF_ROLES.includes(newRole) ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="staff-designation">Designation</Label>
                    <Input
                      id="staff-designation"
                      value={newDesignation}
                      onChange={(e) => setNewDesignation(e.target.value)}
                      placeholder="e.g. Junior Road Inspector"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="staff-dept">
                      {newRole === 'supervisor' ? 'Department Scope (Optional)' : 'Department'}
                    </Label>
                    <select
                      id="staff-dept"
                      value={newDeptId}
                      onChange={(e) => setNewDeptId(e.target.value)}
                      className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                      required={newRole !== 'supervisor'}
                    >
                      <option value="">
                        {newRole === 'supervisor'
                          ? 'All Departments in Zone (Zone-Wide)'
                          : 'Select department'}
                      </option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.department_name} ({d.department_code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="staff-zone">Zone</Label>
                    <select
                      id="staff-zone"
                      value={newZoneId}
                      onChange={(e) => {
                        setNewZoneId(e.target.value);
                        setNewWardId('');
                      }}
                      className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                      required
                    >
                      <option value="">Select zone</option>
                      {zones.map((z) => (
                        <option key={z.id} value={z.id}>
                          {z.zone_name} ({z.zone_code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="staff-ward">Ward (Optional)</Label>
                    <select
                      id="staff-ward"
                      value={newWardId}
                      onChange={(e) => setNewWardId(e.target.value)}
                      className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                    >
                      <option value="">All wards in zone</option>
                      {filteredCreateWards.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.ward_number} — {w.ward_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="staff-supervisor">Escalation Supervisor (Optional)</Label>
                    <select
                      id="staff-supervisor"
                      value={newSupervisorId}
                      onChange={(e) => setNewSupervisorId(e.target.value)}
                      className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                    >
                      <option value="">None assigned</option>
                      {supervisorCandidates.map((sup) => (
                        <option key={sup.id} value={sup.id}>
                          {sup.full_name} ({ROLE_LABELS[sup.role]})
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              ) : null}

              <div className="flex items-end sm:col-span-2 lg:col-span-3">
                <Button type="submit" variant="primary" disabled={isCreatingStaff}>
                  <ShieldCheck className="h-4 w-4" />
                  {isCreatingStaff ? 'Provisioning Account...' : 'Provision Staff Account'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {editingUser ? (
        <Card className="border-navy-200 bg-navy-50/40">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Assign Role &amp; Scope — {editingUser.full_name}</CardTitle>
                <CardDescription>{editingUser.email}</CardDescription>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setEditingUser(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={handleSaveRoleAndScope}
              className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
            >
              <div className="space-y-1.5">
                <Label htmlFor="edit-role">Verified Role</Label>
                <select
                  id="edit-role"
                  value={editRole}
                  onChange={(e) => {
                    const nextRole = e.target.value as UserRole;
                    setEditRole(nextRole);
                    if (nextRole === 'supervisor') {
                      setEditDeptId('');
                    } else if (nextRole === 'officer' || nextRole === 'department_head') {
                      setEditDeptId((prev) => prev || departments[0]?.id || '');
                    }
                  }}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                >
                  {ALL_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </div>

              {STAFF_ROLES.includes(editRole) ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-designation">Designation</Label>
                    <Input
                      id="edit-designation"
                      value={editDesignation}
                      onChange={(e) => setEditDesignation(e.target.value)}
                      placeholder="e.g. Ward Field Officer"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-dept">
                      {editRole === 'supervisor' ? 'Department Scope (Optional)' : 'Department'}
                    </Label>
                    <select
                      id="edit-dept"
                      value={editDeptId}
                      onChange={(e) => setEditDeptId(e.target.value)}
                      className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                      required={editRole !== 'supervisor'}
                    >
                      <option value="">
                        {editRole === 'supervisor'
                          ? 'All Departments in Zone (Zone-Wide)'
                          : 'Select department'}
                      </option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.department_name} ({d.department_code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-zone">Zone</Label>
                    <select
                      id="edit-zone"
                      value={editZoneId}
                      onChange={(e) => {
                        setEditZoneId(e.target.value);
                        setEditWardId('');
                      }}
                      className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                      required
                    >
                      <option value="">Select zone</option>
                      {zones.map((z) => (
                        <option key={z.id} value={z.id}>
                          {z.zone_name} ({z.zone_code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-ward">Ward (Optional)</Label>
                    <select
                      id="edit-ward"
                      value={editWardId}
                      onChange={(e) => setEditWardId(e.target.value)}
                      className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                    >
                      <option value="">All wards in zone</option>
                      {filteredEditWards.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.ward_number} — {w.ward_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-supervisor">Escalation Supervisor</Label>
                    <select
                      id="edit-supervisor"
                      value={editSupervisorId}
                      onChange={(e) => setEditSupervisorId(e.target.value)}
                      className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                    >
                      <option value="">None</option>
                      {supervisorCandidates
                        .filter((sup) => sup.id !== editingUser.id)
                        .map((sup) => (
                          <option key={sup.id} value={sup.id}>
                            {sup.full_name} ({ROLE_LABELS[sup.role]})
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-2 pt-6">
                    <input
                      id="edit-active"
                      type="checkbox"
                      checked={editIsActive}
                      onChange={(e) => setEditIsActive(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-600"
                    />
                    <Label htmlFor="edit-active">Staff assignment active</Label>
                  </div>
                </>
              ) : null}

              <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-3">
                <Button type="submit" variant="accent" disabled={isSavingEdit}>
                  {isSavingEdit ? 'Saving Assignment...' : 'Save Role & Scope'}
                </Button>
                <Button type="button" variant="outline" onClick={() => setEditingUser(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Accounts, Officers &amp; Workload ({filteredUsers.length})</CardTitle>
            <CardDescription>
              Search users, provision staff, activate/deactivate officers, review workload &amp; availability, or send secure password recovery.
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-slate-400" />
              <Input
                aria-label="Search users or officers"
                placeholder="Search name, email, designation..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-9 w-56 pl-8 text-xs"
              />
            </div>
            <select
              aria-label="Filter users by role"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Roles</option>
              {ALL_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading user directory..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : filteredUsers.length === 0 ? (
            <EmptyState
              icon={<Users className="h-6 w-6 text-slate-400" />}
              title="No matching users found"
              description="Adjust your search query or create a verified officer account."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <th className="py-3 pr-4">Name</th>
                    <th className="py-3 pr-4">Email</th>
                    <th className="py-3 pr-4">Role</th>
                    <th className="py-3 pr-4">Department / Zone / Ward</th>
                    <th className="py-3 pr-4">Officer Status, Supervisor &amp; Workload</th>
                    <th className="py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUsers.map((u) => {
                    const dept = u.officer?.department_id
                      ? deptMap.get(u.officer.department_id)
                      : undefined;
                    const zone = u.officer?.zone_id ? zoneMap.get(u.officer.zone_id) : undefined;
                    const ward = u.officer?.ward_id ? wardMap.get(u.officer.ward_id) : undefined;
                    const supervisorUser = u.officer?.escalation_supervisor_id
                      ? userById.get(u.officer.escalation_supervisor_id)
                      : undefined;
                    const openLoad = u.officer ? (workloadByOfficerId[u.officer.id] ?? 0) : 0;

                    return (
                      <tr key={u.id}>
                        <td className="py-3 pr-4">
                          <p className="font-medium text-navy-900">{u.full_name}</p>
                          <p className="text-xs text-slate-400">{u.phone || 'No phone'}</p>
                        </td>
                        <td className="py-3 pr-4 text-slate-600">{u.email}</td>
                        <td className="py-3 pr-4">
                          <Badge
                            variant={
                              u.role === 'admin'
                                ? 'navy'
                                : u.role === 'citizen'
                                  ? 'default'
                                  : 'teal'
                            }
                          >
                            {ROLE_LABELS[u.role] ?? u.role}
                          </Badge>
                        </td>
                        <td className="py-3 pr-4 text-xs text-slate-600">
                          {u.officer ? (
                            <div className="space-y-0.5">
                              <p className="font-medium text-navy-900">
                                {dept?.department_name ??
                                  u.officer.department_id ??
                                  'All Departments (Zone-Wide)'}
                              </p>
                              <p className="text-slate-500">
                                {zone?.zone_name ?? u.officer.zone_id}
                                {ward ? ` • ${ward.ward_number} (${ward.ward_name})` : ' • All Wards'}
                              </p>
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-xs text-slate-600">
                          {u.officer ? (
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-navy-900">{u.officer.designation}</span>
                                <Badge
                                  variant={
                                    u.officer.availability_status === 'available' ? 'success' : 'warning'
                                  }
                                >
                                  {u.officer.availability_status.replace('_', ' ')}
                                </Badge>
                                {!u.officer.is_active ? (
                                  <Badge variant="danger">Deactivated</Badge>
                                ) : null}
                              </div>
                              <p className="text-[11px] text-slate-500">
                                Workload: {openLoad} open
                                {supervisorUser ? ` • Sup: ${supervisorUser.full_name}` : ''}
                              </p>
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 text-right">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => openEditModal(u)}
                            >
                              <UserCog className="h-3.5 w-3.5" />
                              Manage
                            </Button>
                            {u.officer ? (
                              <Button
                                variant={u.officer.is_active ? 'destructive' : 'accent'}
                                size="sm"
                                onClick={() => setConfirmToggleUser(u)}
                              >
                                <Power className="h-3.5 w-3.5" />
                                {u.officer.is_active ? 'Deactivate' : 'Activate'}
                              </Button>
                            ) : null}
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setConfirmResetUser(u)}
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              Reset Access
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(confirmToggleUser)}
        title={
          confirmToggleUser?.officer?.is_active ? 'Deactivate Officer Profile?' : 'Activate Officer Profile?'
        }
        description={
          confirmToggleUser?.officer?.is_active
            ? `Deactivating ${confirmToggleUser.full_name} stops automated assignment to this officer.`
            : `Activating ${confirmToggleUser?.full_name ?? ''} makes this officer eligible for routing.`
        }
        confirmLabel={confirmToggleUser?.officer?.is_active ? 'Deactivate Officer' : 'Activate Officer'}
        variant={confirmToggleUser?.officer?.is_active ? 'destructive' : 'primary'}
        isLoading={isConfirmBusy}
        onConfirm={handleToggleOfficerConfirm}
        onCancel={() => setConfirmToggleUser(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmResetUser)}
        title="Send Secure Password Recovery?"
        description={`Trigger a Supabase Auth password reset link to ${confirmResetUser?.email ?? ''}?`}
        confirmLabel="Send Recovery Email"
        variant="primary"
        isLoading={isConfirmBusy}
        onConfirm={handleResetAccessConfirm}
        onCancel={() => setConfirmResetUser(null)}
      />
    </div>
  );
}
