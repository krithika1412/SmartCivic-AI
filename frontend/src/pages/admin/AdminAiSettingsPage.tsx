import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { GitMerge, RefreshCw, Save, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { AdminSlaAndPolicyPanel } from '@/components/admin/AdminSlaAndPolicyPanel';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { complaintService } from '@/services/complaintService';
import { duplicateService } from '@/services/duplicateService';
import { riskService } from '@/services/riskService';
import { routingService } from '@/services/routingService';

export function AdminAiSettingsPage() {
  const { session } = useAuth();
  const accessToken = session?.access_token ?? '';

  const deptsQuery = useCallback(() => routingService.listDepartments(), []);
  const catsQuery = useCallback(() => complaintService.listCategories(), []);
  const { data: deptsData } = useAsyncQuery(deptsQuery);
  const { data: catsData } = useAsyncQuery(catsQuery);

  const departments = useMemo(() => deptsData ?? [], [deptsData]);
  const categories = useMemo(() => catsData ?? [], [catsData]);

  const [isLoading, setIsLoading] = useState(true);
  const [mediumThreshold, setMediumThreshold] = useState('30');
  const [highThreshold, setHighThreshold] = useState('60');
  const [reviewConfidence, setReviewConfidence] = useState('0.60');
  const [factorWeights, setFactorWeights] = useState<Record<string, number>>({});
  const [isSavingRisk, setIsSavingRisk] = useState(false);

  const [dupSimThreshold, setDupSimThreshold] = useState('0.72');
  const [dupSugThreshold, setDupSugThreshold] = useState('0.50');
  const [dupDistMeters, setDupDistMeters] = useState('250');
  const [dupTimeHours, setDupTimeHours] = useState('168');
  const [isSavingDup, setIsSavingDup] = useState(false);

  const [pendingConfirm, setPendingConfirm] = useState<'risk' | 'duplicate' | null>(null);

  const loadSettings = useCallback(async () => {
    setIsLoading(true);
    const [riskRes, dupRes] = await Promise.all([
      riskService.getConfig(),
      duplicateService.getConfig(),
    ]);
    if (riskRes.data) {
      setMediumThreshold(String(riskRes.data.medium_threshold));
      setHighThreshold(String(riskRes.data.high_threshold));
      setReviewConfidence(String(riskRes.data.review_confidence_threshold));
      setFactorWeights(riskRes.data.factor_weights ?? {});
    }
    if (dupRes.data) {
      setDupSimThreshold(String(dupRes.data.similarity_threshold));
      setDupSugThreshold(String(dupRes.data.suggestion_threshold));
      setDupDistMeters(String(dupRes.data.max_distance_meters));
      setDupTimeHours(String(dupRes.data.max_time_window_hours));
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const executeRiskSave = async () => {
    if (!accessToken) {
      toast.error('Admin session token required.');
      return;
    }
    const med = Number(mediumThreshold);
    const high = Number(highThreshold);
    const conf = Number(reviewConfidence);
    if (Number.isNaN(med) || Number.isNaN(high) || high <= med) {
      toast.error('High threshold must exceed Medium threshold.');
      return;
    }

    setIsSavingRisk(true);
    const res = await riskService.updateConfig(
      {
        medium_threshold: med,
        high_threshold: high,
        review_confidence_threshold: conf,
        factor_weights: factorWeights,
      },
      accessToken,
    );
    setIsSavingRisk(false);
    setPendingConfirm(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('AI severity thresholds, factor weights, and confidence cutoff updated.');
  };

  const executeDupSave = async () => {
    if (!accessToken) {
      toast.error('Admin session token required.');
      return;
    }
    const sim = Number(dupSimThreshold);
    const sug = Number(dupSugThreshold);
    const dist = Number(dupDistMeters);
    const hrs = Number(dupTimeHours);
    if (sim < sug) {
      toast.error('Auto-merge similarity threshold must be >= suggestion threshold.');
      return;
    }

    setIsSavingDup(true);
    const res = await duplicateService.updateConfig(
      {
        similarity_threshold: sim,
        suggestion_threshold: sug,
        max_distance_meters: dist,
        max_time_window_hours: hrs,
      },
      accessToken,
    );
    setIsSavingDup(false);
    setPendingConfirm(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Duplicate similarity and distance thresholds saved.');
  };

  const handleRiskFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    setPendingConfirm('risk');
  };

  const handleDupFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    setPendingConfirm('duplicate');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI, SLA & Escalation Settings"
        description="Configure severity cutoffs, risk factor weights, NLP confidence thresholds, duplicate similarity/distance limits, SLA deadlines, and escalation policies."
        badge={<Badge variant="navy">AI Governance</Badge>}
        actions={
          <Button variant="outline" size="sm" onClick={loadSettings}>
            <RefreshCw className="h-3.5 w-3.5" />
            Reload Settings
          </Button>
        }
      />

      {isLoading ? (
        <LoadingState message="Loading active AI engine configurations..." />
      ) : (
        <>
          {/* Severity Thresholds, Confidence Cutoff & Risk Factor Weights */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-teal-600" />
                Severity Thresholds, Classification Confidence &amp; Risk Weights
              </CardTitle>
              <CardDescription>
                Control hybrid risk scoring cutoffs (0–100), NLP/CV low-confidence review threshold, and factor weights.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleRiskFormSubmit} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor="ai-med-thresh">Medium Severity Cutoff (≥)</Label>
                    <Input
                      id="ai-med-thresh"
                      type="number"
                      step="0.5"
                      value={mediumThreshold}
                      onChange={(e) => setMediumThreshold(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="ai-high-thresh">High Severity Cutoff (≥)</Label>
                    <Input
                      id="ai-high-thresh"
                      type="number"
                      step="0.5"
                      value={highThreshold}
                      onChange={(e) => setHighThreshold(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="ai-conf-cutoff">Classification Confidence Threshold</Label>
                    <Input
                      id="ai-conf-cutoff"
                      type="number"
                      step="0.05"
                      min="0"
                      max="1"
                      value={reviewConfidence}
                      onChange={(e) => setReviewConfidence(e.target.value)}
                      required
                    />
                  </div>
                </div>

                {Object.keys(factorWeights).length > 0 ? (
                  <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs font-semibold uppercase text-slate-600">
                      Risk Factor Weights
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      {Object.entries(factorWeights).map(([key, val]) => (
                        <div key={key} className="space-y-1">
                          <Label htmlFor={`weight-${key}`} className="text-xs capitalize">
                            {key.replace(/_/g, ' ')}
                          </Label>
                          <Input
                            id={`weight-${key}`}
                            type="number"
                            step="0.05"
                            min="0"
                            max="5"
                            value={String(val)}
                            onChange={(e) =>
                              setFactorWeights((prev) => ({
                                ...prev,
                                [key]: Number(e.target.value) || 0,
                              }))
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <Button type="submit" variant="primary" size="sm" disabled={isSavingRisk}>
                  <Save className="h-3.5 w-3.5" />
                  Save Risk &amp; Confidence Config
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Duplicate Detection Settings */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <GitMerge className="h-4 w-4 text-teal-600" />
                Duplicate Detection Thresholds
              </CardTitle>
              <CardDescription>
                Tune similarity cutoffs, spatial GPS radius (meters), and time window for incident deduplication.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleDupFormSubmit} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <div className="space-y-1">
                  <Label htmlFor="dup-sim">Duplicate Similarity Threshold</Label>
                  <Input
                    id="dup-sim"
                    type="number"
                    step="0.01"
                    min="0.30"
                    max="0.99"
                    value={dupSimThreshold}
                    onChange={(e) => setDupSimThreshold(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="dup-sug">Review Suggestion Threshold</Label>
                  <Input
                    id="dup-sug"
                    type="number"
                    step="0.01"
                    min="0.20"
                    max="0.95"
                    value={dupSugThreshold}
                    onChange={(e) => setDupSugThreshold(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="dup-dist">Duplicate Distance Threshold (m)</Label>
                  <Input
                    id="dup-dist"
                    type="number"
                    min="10"
                    max="10000"
                    value={dupDistMeters}
                    onChange={(e) => setDupDistMeters(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="dup-time">Time Window (hours)</Label>
                  <Input
                    id="dup-time"
                    type="number"
                    min="1"
                    max="8760"
                    value={dupTimeHours}
                    onChange={(e) => setDupTimeHours(e.target.value)}
                    required
                  />
                </div>
                <div className="flex items-end">
                  <Button type="submit" variant="primary" size="sm" disabled={isSavingDup}>
                    <Save className="h-3.5 w-3.5" />
                    Save Duplicate Config
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* SLA & Escalation Policies */}
          <AdminSlaAndPolicyPanel departments={departments} categories={categories} />
        </>
      )}

      <ConfirmDialog
        open={pendingConfirm === 'risk'}
        title="Update Risk & Severity Thresholds?"
        description="Changing severity cutoffs, weights, or confidence threshold immediately alters AI classification & priority routing for new complaints."
        confirmLabel="Confirm Update"
        isLoading={isSavingRisk}
        onConfirm={executeRiskSave}
        onCancel={() => setPendingConfirm(null)}
      />

      <ConfirmDialog
        open={pendingConfirm === 'duplicate'}
        title="Update Duplicate Detection Thresholds?"
        description="Updating similarity or GPS radius immediately applies to automated duplicate detection checks."
        confirmLabel="Confirm Update"
        isLoading={isSavingDup}
        onConfirm={executeDupSave}
        onCancel={() => setPendingConfirm(null)}
      />
    </div>
  );
}
