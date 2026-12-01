import { useMemo, useState, type FormEvent } from 'react';
import { Building2, Edit3, Plus, Power, Save, X } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { routingService } from '@/services/routingService';
import type { Department } from '@/types';

interface AdminDepartmentCrudCardProps {
  departments: Department[];
  onChanged: () => void;
}

export function AdminDepartmentCrudCard({
  departments,
  onChanged,
}: AdminDepartmentCrudCardProps) {
  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [mainDeptId, setMainDeptId] = useState('');
  const [requireProof, setRequireProof] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  const [confirmToggleDept, setConfirmToggleDept] = useState<Department | null>(null);
  const [isToggling, setIsToggling] = useState(false);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setCode('');
    setDescription('');
    setContactEmail('');
    setMainDeptId('');
    setRequireProof(true);
  };

  const startEdit = (dept: Department) => {
    setEditingId(dept.id);
    setName(dept.department_name);
    setCode(dept.department_code);
    setDescription(dept.description ?? '');
    setContactEmail(dept.contact_email ?? '');
    setMainDeptId(dept.main_department_id ?? '');
    setRequireProof(dept.require_resolution_proof ?? true);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !code.trim()) {
      toast.error('Department name and code are required.');
      return;
    }

    setIsSaving(true);
    const existing = editingId ? deptMap.get(editingId) : undefined;
    const res = await routingService.upsertDepartment({
      id: editingId ?? undefined,
      department_name: name,
      department_code: code,
      description,
      main_department_id: mainDeptId || null,
      contact_email: contactEmail,
      require_resolution_proof: requireProof,
      is_active: existing?.is_active ?? true,
    });
    setIsSaving(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(
      editingId ? `Updated department ${code.toUpperCase()}.` : `Created department ${code.toUpperCase()}.`,
    );
    resetForm();
    onChanged();
  };

  const handleConfirmToggle = async () => {
    if (!confirmToggleDept) return;
    setIsToggling(true);
    const nextState = !confirmToggleDept.is_active;
    const res = await routingService.toggleDepartmentActive(confirmToggleDept.id, nextState);
    setIsToggling(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(
      `${confirmToggleDept.department_name} ${nextState ? 'enabled' : 'disabled'}.`,
    );
    setConfirmToggleDept(null);
    onChanged();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-teal-600" />
          Department Directory &amp; Hierarchy
        </CardTitle>
        <CardDescription>
          Create departments, edit details, configure parent-child hierarchy, require resolution proof photos, and enable or disable routing availability.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <form onSubmit={handleSubmit} className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <Label htmlFor="dept-name-input">Department Name</Label>
            <Input
              id="dept-name-input"
              placeholder="e.g. Roads & Bridges"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dept-code-input">Code</Label>
            <Input
              id="dept-code-input"
              placeholder="e.g. DEPT-ROADS"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dept-parent-select">Parent Department (Hierarchy)</Label>
            <select
              id="dept-parent-select"
              value={mainDeptId}
              onChange={(e) => setMainDeptId(e.target.value)}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">None (Top-Level Department)</option>
              {departments
                .filter((d) => d.id !== editingId)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.department_name} ({d.department_code})
                  </option>
                ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="dept-email-input">Contact Email</Label>
            <Input
              id="dept-email-input"
              type="email"
              placeholder="roads@municipality.gov"
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="dept-desc-input">Description</Label>
            <Input
              id="dept-desc-input"
              placeholder="Scope of civic infrastructure maintenance..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 pt-4 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={requireProof}
              onChange={(e) => setRequireProof(e.target.checked)}
            />
            Require resolution proof photos before closing
          </label>
          <div className="flex items-end gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={isSaving}>
              {editingId ? <Save className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {editingId ? 'Save Department' : 'Create Department'}
            </Button>
            {editingId ? (
              <Button type="button" variant="outline" size="sm" onClick={resetForm}>
                <X className="h-3.5 w-3.5" />
                Cancel
              </Button>
            ) : null}
          </div>
        </form>

        <div className="space-y-2">
          {departments.map((dept) => {
            const parent = dept.main_department_id ? deptMap.get(dept.main_department_id) : null;
            return (
              <div
                key={dept.id}
                className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-navy-900">{dept.department_name}</span>
                    <Badge variant="navy">{dept.department_code}</Badge>
                    <Badge variant={dept.is_active ? 'success' : 'warning'}>
                      {dept.is_active ? 'Active' : 'Disabled'}
                    </Badge>
                    {parent ? (
                      <Badge variant="teal">Child of {parent.department_code}</Badge>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-slate-500">
                    {dept.description || 'No description'}
                    {dept.contact_email ? ` • ${dept.contact_email}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => startEdit(dept)}>
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant={dept.is_active ? 'destructive' : 'accent'}
                    size="sm"
                    onClick={() => setConfirmToggleDept(dept)}
                  >
                    <Power className="h-3.5 w-3.5" />
                    {dept.is_active ? 'Disable' : 'Enable'}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>

      <ConfirmDialog
        open={Boolean(confirmToggleDept)}
        title={
          confirmToggleDept?.is_active ? 'Disable Department?' : 'Enable Department?'
        }
        description={
          confirmToggleDept?.is_active
            ? `Disabling ${confirmToggleDept.department_name} removes it from automated AI routing.`
            : `Enabling ${confirmToggleDept?.department_name ?? ''} allows complaints to route to this department.`
        }
        confirmLabel={confirmToggleDept?.is_active ? 'Disable Department' : 'Enable Department'}
        variant={confirmToggleDept?.is_active ? 'destructive' : 'primary'}
        isLoading={isToggling}
        onConfirm={handleConfirmToggle}
        onCancel={() => setConfirmToggleDept(null)}
      />
    </Card>
  );
}
