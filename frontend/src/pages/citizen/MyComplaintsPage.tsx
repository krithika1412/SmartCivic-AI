import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Eye, FilePlus2, HandHelping, RefreshCw, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import type { ComplaintStatus } from '@/types';

const STATUS_OPTIONS: ComplaintStatus[] = [
  'submitted',
  'triaged',
  'assigned',
  'accepted',
  'in_progress',
  'awaiting_verification',
  'on_hold',
  'escalated',
  'resolved',
  'closed',
  'reopened',
  'rejected',
];

export function MyComplaintsPage() {
  const { profile, session } = useAuth();
  const userId = profile?.id;

  const query = useCallback(
    () => complaintService.listMyComplaints(userId ?? ''),
    [userId],
  );
  const { data, error, isLoading, refetch } = useAsyncQuery(query, {
    enabled: Boolean(userId),
  });
  const complaints = useMemo(() => data ?? [], [data]);

  const categoriesQuery = useCallback(() => complaintService.listCategories(), []);
  const { data: categoriesData } = useAsyncQuery(categoriesQuery);

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  // Support / corroborate an existing complaint by complaint number
  const [showSupportForm, setShowSupportForm] = useState(false);
  const [supportNumber, setSupportNumber] = useState('');
  const [supportDetails, setSupportDetails] = useState('');
  const [isSupporting, setIsSupporting] = useState(false);

  const categoryOptions = useMemo(() => {
    const names = new Set<string>();
    for (const cat of categoriesData ?? []) names.add(cat.category_name);
    for (const c of complaints) names.add(c.category);
    return Array.from(names).sort();
  }, [categoriesData, complaints]);

  const filteredComplaints = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return complaints.filter((c) => {
      if (statusFilter && c.status !== statusFilter) return false;
      if (categoryFilter && c.category !== categoryFilter) return false;
      if (term) {
        const matchesNumber = c.complaint_number.toLowerCase().includes(term);
        const matchesTitle = c.title.toLowerCase().includes(term);
        if (!matchesNumber && !matchesTitle) return false;
      }
      return true;
    });
  }, [complaints, searchTerm, statusFilter, categoryFilter]);

  const handleSupportIncident = async (event: FormEvent) => {
    event.preventDefault();
    if (!session?.access_token) {
      toast.error('You must be signed in to support an existing complaint.');
      return;
    }
    if (!supportNumber.trim() || supportDetails.trim().length < 5) {
      toast.error('Enter a valid complaint number and supporting details.');
      return;
    }

    setIsSupporting(true);
    const res = await complaintService.corroborateComplaint(
      supportNumber.trim(),
      supportDetails.trim(),
      session.access_token,
    );
    setIsSupporting(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Unable to attach supporting report.');
      return;
    }

    toast.success(res.data.message);
    setSupportNumber('');
    setSupportDetails('');
    setShowSupportForm(false);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="My Complaints"
        description="Search by complaint number, filter by status or category, and inspect live department updates."
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowSupportForm((prev) => !prev)}
            >
              <HandHelping className="h-4 w-4" />
              Support Existing Incident
            </Button>
            <Button variant="outline" size="sm" onClick={refetch}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            <Link to="/citizen/submit">
              <Button variant="accent" size="sm">
                <FilePlus2 className="h-4 w-4" />
                Submit Complaint
              </Button>
            </Link>
          </>
        }
      />

      {showSupportForm ? (
        <Card className="border-teal-200 bg-teal-50/30">
          <CardHeader>
            <CardTitle>Report Same Incident / Support Existing Complaint</CardTitle>
            <CardDescription>
              Already know an active complaint number (e.g. SC-2026-00001) for the same civic issue?
              Attach a supporting observation to elevate its community impact without filing a
              duplicate ticket.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSupportIncident} className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="support-number">Existing Complaint Number</Label>
                <Input
                  id="support-number"
                  value={supportNumber}
                  onChange={(e) => setSupportNumber(e.target.value)}
                  placeholder="SC-2026-00001"
                  required
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="support-details">Additional Observation</Label>
                <Input
                  id="support-details"
                  value={supportDetails}
                  onChange={(e) => setSupportDetails(e.target.value)}
                  placeholder="Describe what you observed at the same location..."
                  required
                />
              </div>
              <div className="flex items-center gap-2 sm:col-span-3">
                <Button type="submit" variant="primary" size="sm" disabled={isSupporting}>
                  {isSupporting ? 'Submitting...' : 'Submit Supporting Report'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowSupportForm(false)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {/* Search & Filters */}
      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-4">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
            <Input
              aria-label="Search by complaint number or title"
              placeholder="Search by complaint # (e.g. SC-2026-00001) or title..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-9"
            />
          </div>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
          >
            <option value="">All Statuses</option>
            {STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {status.replace('_', ' ')}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
          >
            <option value="">All Categories</option>
            {categoryOptions.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Complaint History ({filteredComplaints.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading your complaints..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : filteredComplaints.length === 0 ? (
            <EmptyState
              title={complaints.length === 0 ? 'No complaints found' : 'No matching complaints'}
              description={
                complaints.length === 0
                  ? 'You do not have any complaints recorded in Supabase yet.'
                  : 'Try clearing your search query or status/category filters.'
              }
              action={
                complaints.length === 0 ? (
                  <Link to="/citizen/submit">
                    <Button variant="primary" size="sm">
                      Submit Your First Complaint
                    </Button>
                  </Link>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchTerm('');
                      setStatusFilter('');
                      setCategoryFilter('');
                    }}
                  >
                    Clear Filters
                  </Button>
                )
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <th className="py-3 pr-4">Complaint #</th>
                    <th className="py-3 pr-4">Title</th>
                    <th className="py-3 pr-4">Category</th>
                    <th className="py-3 pr-4">Severity</th>
                    <th className="py-3 pr-4">Status</th>
                    <th className="py-3 pr-4">Submitted</th>
                    <th className="py-3 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredComplaints.map((c) => (
                    <tr key={c.id}>
                      <td className="py-3 pr-4 font-mono text-xs font-medium text-teal-700">
                        {c.complaint_number}
                      </td>
                      <td className="py-3 pr-4 font-medium text-navy-900">{c.title}</td>
                      <td className="py-3 pr-4 text-slate-600">{c.category}</td>
                      <td className="py-3 pr-4">
                        <ComplaintSeverityBadge severity={c.severity} />
                      </td>
                      <td className="py-3 pr-4">
                        <ComplaintStatusBadge status={c.status} />
                      </td>
                      <td className="py-3 pr-4 text-xs text-slate-500">
                        {formatDateTime(c.created_at)}
                      </td>
                      <td className="py-3 text-right">
                        <Link to={`/citizen/complaints/${c.id}`}>
                          <Button variant="outline" size="sm">
                            <Eye className="h-3.5 w-3.5" />
                            View
                          </Button>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
