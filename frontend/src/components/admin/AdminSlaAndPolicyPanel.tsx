import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { BellRing, Clock, Play, Plus, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { slaService } from '@/services/slaService';
import type { ComplaintCategory, ComplaintSeverity, Department } from '@/types';

interface AdminSlaAndPolicyPanelProps {
  departments: Department[];
  categories: ComplaintCategory[];
}

export function AdminSlaAndPolicyPanel({
  departments,
  categories,
}: AdminSlaAndPolicyPanelProps) {
  const { session } = useAuth();
  const accessToken = session?.access_token ?? '';

  const rulesQuery = useCallback(() => slaService.listSlaRules(), []);
  const policiesQuery = useCallback(() => slaService.listPolicies(), []);

  const { data: rulesData, refetch: refetchRules } = useAsyncQuery(rulesQuery);
  const { data: policiesData, refetch: refetchPolicies } = useAsyncQuery(policiesQuery);

  const rules = useMemo(() => rulesData ?? [], [rulesData]);
  const policies = useMemo(() => policiesData ?? [], [policiesData]);
  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);

  // SLA Rule form
  const [ruleCategory, setRuleCategory] = useState('');
  const [ruleSeverity, setRuleSeverity] = useState<ComplaintSeverity>('High');
  const [ruleDeptId, setRuleDeptId] = useState('');
  const [rulePriorityTier, setRulePriorityTier] = useState<'' | 'standard' | 'priority' | 'critical'>('');
  const [ruleResolutionHours, setRuleResolutionHours] = useState('24');
  const [ruleAckHours, setRuleAckHours] = useState('2');
  const [isSavingRule, setIsSavingRule] = useState(false);

  // Notification & Escalation Policy form
  const [policyName, setPolicyName] = useState('');
  const [policyDeptId, setPolicyDeptId] = useState('');
  const [policySeverity, setPolicySeverity] = useState<ComplaintSeverity | ''>('High');
  const [unackHours, setUnackHours] = useState('2');
  const [warnBeforeHours, setWarnBeforeHours] = useState('4');
  const [cooldownHours, setCooldownHours] = useState('6');
  const [autoEscalateHigh, setAutoEscalateHigh] = useState(true);
  const [notifyInApp, setNotifyInApp] = useState(true);
  const [notifyEmail, setNotifyEmail] = useState(false);
  const [isSavingPolicy, setIsSavingPolicy] = useState(false);
  const [isRunningSweep, setIsRunningSweep] = useState(false);

  const effectiveCategory = ruleCategory || categories[0]?.category_name || '';

  const handleSaveRule = async (event: FormEvent) => {
    event.preventDefault();
    if (!effectiveCategory) {
      toast.error('Select or enter a complaint category.');
      return;
    }

    setIsSavingRule(true);
    const res = await slaService.createOrUpdateSlaRule({
      category: effectiveCategory,
      severity: ruleSeverity,
      department_id: ruleDeptId || null,
      priority_tier: rulePriorityTier || null,
      resolution_hours: Number(ruleResolutionHours) || 24,
      acknowledgement_hours: Number(ruleAckHours) || 4,
    });
    setIsSavingRule(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`Saved SLA deadline rule for ${effectiveCategory} (${ruleSeverity}).`);
    refetchRules();
  };

  const handleDeleteRule = async (id: string) => {
    const res = await slaService.deleteSlaRule(id);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Deleted SLA rule.');
    refetchRules();
  };

  const handleSavePolicy = async (event: FormEvent) => {
    event.preventDefault();
    if (!policyName.trim()) {
      toast.error('Enter a policy name.');
      return;
    }

    setIsSavingPolicy(true);
    const res = await slaService.upsertPolicy({
      policy_name: policyName,
      department_id: policyDeptId || null,
      severity: policySeverity || null,
      unacknowledged_escalation_hours: Number(unackHours) || 2,
      sla_warning_before_hours: Number(warnBeforeHours) || 4,
      escalation_cooldown_hours: Number(cooldownHours) || 6,
      auto_escalate_high_severity: autoEscalateHigh,
      notify_in_app: notifyInApp,
      notify_email: notifyEmail,
      is_active: true,
    });
    setIsSavingPolicy(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setPolicyName('');
    toast.success('Saved notification & escalation policy.');
    refetchPolicies();
  };

  const handleRunSweep = async () => {
    if (!accessToken) {
      toast.error('Admin session token required.');
      return;
    }
    setIsRunningSweep(true);
    const res = await slaService.runSlaMonitorSweep(accessToken);
    setIsRunningSweep(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Failed to execute SLA sweep.');
      return;
    }
    toast.success(
      `SLA sweep checked ${res.data.checked_complaints} open complaint(s), dispatched ${res.data.notifications_dispatched} alert(s), triggered ${res.data.unacknowledged_escalations + res.data.overdue_escalations} escalation(s).`,
    );
  };

  return (
    <div className="space-y-6">
      {/* Admin-Configurable SLA Rules */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-teal-600" />
              Configurable SLA Resolution Deadlines
            </CardTitle>
            <CardDescription>
              Configure resolution &amp; acknowledgement deadlines by complaint category, severity, department, and optional priority tier.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="accent"
            size="sm"
            disabled={isRunningSweep}
            onClick={handleRunSweep}
          >
            <Play className="h-3.5 w-3.5" />
            {isRunningSweep ? 'Running Sweep...' : 'Run SLA Monitor Sweep'}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleSaveRule} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <div>
              <Label htmlFor="sla-category">Category</Label>
              <select
                id="sla-category"
                value={effectiveCategory}
                onChange={(e) => setRuleCategory(e.target.value)}
                className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.category_name}>
                    {c.category_name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="sla-severity">Severity</Label>
              <select
                id="sla-severity"
                value={ruleSeverity}
                onChange={(e) => setRuleSeverity(e.target.value as ComplaintSeverity)}
                className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                <option value="High">High</option>
                <option value="Medium">Medium</option>
                <option value="Low">Low</option>
              </select>
            </div>
            <div>
              <Label htmlFor="sla-dept">Department (Optional)</Label>
              <select
                id="sla-dept"
                value={ruleDeptId}
                onChange={(e) => setRuleDeptId(e.target.value)}
                className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.department_code}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="sla-priority">Priority Tier</Label>
              <select
                id="sla-priority"
                value={rulePriorityTier}
                onChange={(e) =>
                  setRulePriorityTier(
                    e.target.value as '' | 'standard' | 'priority' | 'critical',
                  )
                }
                className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                <option value="">Any</option>
                <option value="standard">Standard</option>
                <option value="priority">Priority</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label htmlFor="sla-res-hrs">SLA (h)</Label>
                <Input
                  id="sla-res-hrs"
                  type="number"
                  min={1}
                  value={ruleResolutionHours}
                  onChange={(e) => setRuleResolutionHours(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="sla-ack-hrs">Ack (h)</Label>
                <Input
                  id="sla-ack-hrs"
                  type="number"
                  min={1}
                  value={ruleAckHours}
                  onChange={(e) => setRuleAckHours(e.target.value)}
                />
              </div>
            </div>
            <div className="flex items-end">
              <Button type="submit" variant="primary" size="sm" disabled={isSavingRule}>
                <Plus className="h-4 w-4" />
                Add SLA Rule
              </Button>
            </div>
          </form>

          {rules.length === 0 ? (
            <EmptyState
              title="No SLA rules configured"
              description="Add category/severity/department SLA rules above."
            />
          ) : (
            <div className="space-y-2">
              {rules.map((r) => {
                const dept = r.department_id ? deptMap.get(r.department_id) : null;
                return (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={r.severity === 'High' ? 'danger' : 'navy'}>
                        {r.severity}
                      </Badge>
                      <span className="font-medium text-navy-900">{r.category}</span>
                      <span className="text-slate-600">
                        Dept: {dept?.department_code ?? 'Global'}
                        {r.priority_tier ? ` • Priority: ${r.priority_tier}` : ''}
                      </span>
                      <Badge variant="teal">Resolve ≤ {r.resolution_hours}h</Badge>
                      <Badge variant="default">Ack ≤ {r.acknowledgement_hours ?? 4}h</Badge>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteRule(r.id)}
                      aria-label={`Delete SLA rule ${r.category}`}
                      className="cursor-pointer rounded p-1 text-red-600 hover:bg-red-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Notification & Escalation Policies */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <BellRing className="h-4 w-4 text-teal-600" />
            Notification &amp; Escalation Policies
          </CardTitle>
          <CardDescription>
            Control unacknowledged escalation timers, SLA warning lead times, cooldown deduplication, and notification channels.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleSavePolicy} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Input
              aria-label="Policy name"
              placeholder="Policy name (e.g., Electrical High Priority)"
              value={policyName}
              onChange={(e) => setPolicyName(e.target.value)}
              required
            />
            <select
              aria-label="Policy department"
              value={policyDeptId}
              onChange={(e) => setPolicyDeptId(e.target.value)}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">Global (All Departments)</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.department_name}
                </option>
              ))}
            </select>
            <select
              aria-label="Policy severity"
              value={policySeverity}
              onChange={(e) => setPolicySeverity(e.target.value as ComplaintSeverity | '')}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Severities</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Low">Low</option>
            </select>
            <div className="grid grid-cols-3 gap-1.5">
              <Input
                type="number"
                min={1}
                aria-label="Unacknowledged escalation hours"
                title="Unacknowledged Escalation (hours)"
                value={unackHours}
                onChange={(e) => setUnackHours(e.target.value)}
              />
              <Input
                type="number"
                min={0}
                aria-label="Warning before SLA hours"
                title="SLA Warning Lead (hours)"
                value={warnBeforeHours}
                onChange={(e) => setWarnBeforeHours(e.target.value)}
              />
              <Input
                type="number"
                min={1}
                aria-label="Cooldown hours"
                title="Cooldown (hours)"
                value={cooldownHours}
                onChange={(e) => setCooldownHours(e.target.value)}
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={autoEscalateHigh}
                onChange={(e) => setAutoEscalateHigh(e.target.checked)}
              />
              Auto-escalate unacknowledged High severity
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={notifyInApp}
                onChange={(e) => setNotifyInApp(e.target.checked)}
              />
              Enable In-App Realtime Notifications
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={notifyEmail}
                onChange={(e) => setNotifyEmail(e.target.checked)}
              />
              Enable Email Alerts (if SMTP configured)
            </label>
            <Button type="submit" variant="primary" size="sm" disabled={isSavingPolicy}>
              <Save className="h-3.5 w-3.5" />
              Save Policy
            </Button>
          </form>

          {policies.length > 0 ? (
            <div className="space-y-2">
              {policies.map((pol) => (
                <div
                  key={pol.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-semibold text-navy-900">{pol.policy_name}</span>{' '}
                    <span className="text-slate-500">
                      • Unack escalate: {pol.unacknowledged_escalation_hours}h • Warn:{' '}
                      {pol.sla_warning_before_hours}h • Cooldown: {pol.escalation_cooldown_hours}h
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {pol.notify_in_app ? <Badge variant="teal">In-App</Badge> : null}
                    {pol.notify_email ? <Badge variant="navy">Email</Badge> : null}
                    {pol.severity ? <Badge variant="default">{pol.severity}</Badge> : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
