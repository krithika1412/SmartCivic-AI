import { useCallback, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Edit3,
  FileUp,
  Layers,
  Map as MapIcon,
  Plus,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { CivicLocationMap } from '@/components/maps/CivicLocationMap';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { complaintService } from '@/services/complaintService';
import { locationService } from '@/services/locationService';
import { extractValidBoundaryGeometries, wardService } from '@/services/wardService';
import type { Complaint, Ward, Zone } from '@/types';

interface AdminGeoData {
  zones: Zone[];
  wards: Ward[];
  complaints: Complaint[];
}

async function fetchAdminGeoData() {
  const [zonesRes, wardsRes, complaintsRes] = await Promise.all([
    wardService.listZones(),
    wardService.listWards(),
    complaintService.listScopedComplaints(200),
  ]);

  const error = zonesRes.error || wardsRes.error || complaintsRes.error;
  if (error) {
    return { data: null, error };
  }

  return {
    data: {
      zones: zonesRes.data ?? [],
      wards: wardsRes.data ?? [],
      complaints: complaintsRes.data ?? [],
    } satisfies AdminGeoData,
    error: null,
  };
}

export function AdminWardsPage() {
  const query = useCallback(() => fetchAdminGeoData(), []);
  const { data, error, isLoading, refetch } = useAsyncQuery(query);

  const zones = useMemo(() => data?.zones ?? [], [data?.zones]);
  const wards = useMemo(() => data?.wards ?? [], [data?.wards]);
  const complaints = useMemo(() => data?.complaints ?? [], [data?.complaints]);

  const coverage = useMemo(
    () => locationService.summarizeGeographicCoverage(complaints),
    [complaints],
  );

  // Zone creation state
  const [showZoneForm, setShowZoneForm] = useState(false);
  const [zoneName, setZoneName] = useState('');
  const [zoneCode, setZoneCode] = useState('');
  const [isSavingZone, setIsSavingZone] = useState(false);

  // Ward create/edit & GeoJSON import state
  const [showWardForm, setShowWardForm] = useState(false);
  const [editingWard, setEditingWard] = useState<Ward | null>(null);
  const [wardNumber, setWardNumber] = useState('');
  const [wardName, setWardName] = useState('');
  const [wardZoneId, setWardZoneId] = useState('');
  const [wardIsActive, setWardIsActive] = useState(true);
  const [geoJsonText, setGeoJsonText] = useState('');
  const [isSavingWard, setIsSavingWard] = useState(false);
  const geoFileInputRef = useRef<HTMLInputElement>(null);

  // Bulk FeatureCollection import
  const [bulkZoneId, setBulkZoneId] = useState('');
  const [isBulkImporting, setIsBulkImporting] = useState(false);
  const bulkFileInputRef = useRef<HTMLInputElement>(null);

  const openCreateWard = () => {
    setEditingWard(null);
    setWardNumber('');
    setWardName('');
    setWardZoneId(zones[0]?.id ?? '');
    setWardIsActive(true);
    setGeoJsonText('');
    setShowWardForm(true);
  };

  const openEditWard = (ward: Ward) => {
    setEditingWard(ward);
    setWardNumber(ward.ward_number);
    setWardName(ward.ward_name);
    setWardZoneId(ward.zone_id);
    setWardIsActive(ward.is_active);
    setGeoJsonText(ward.boundary_geojson ? JSON.stringify(ward.boundary_geojson, null, 2) : '');
    setShowWardForm(true);
  };

  const handleCreateZone = async (event: FormEvent) => {
    event.preventDefault();
    if (!zoneName.trim() || !zoneCode.trim()) {
      toast.error('Zone name and zone code are required.');
      return;
    }

    setIsSavingZone(true);
    const res = await wardService.createZone({
      zone_name: zoneName,
      zone_code: zoneCode,
    });
    setIsSavingZone(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    toast.success(`Zone ${zoneCode.toUpperCase()} created.`);
    setZoneName('');
    setZoneCode('');
    setShowZoneForm(false);
    refetch();
  };

  const handleGeoFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      const parsed = JSON.parse(content) as unknown;
      const geometries = extractValidBoundaryGeometries(parsed);
      setGeoJsonText(JSON.stringify(geometries[0].geometry, null, 2));
      toast.success(`Loaded ${geometries[0].geometry.type} geometry from ${file.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Invalid GeoJSON file.');
    }
  };

  const handleSaveWard = async (event: FormEvent) => {
    event.preventDefault();
    if (!wardNumber.trim() || !wardName.trim() || !wardZoneId) {
      toast.error('Ward number, ward name, and zone are required.');
      return;
    }

    let parsedBoundary: Record<string, unknown> | null = null;
    if (geoJsonText.trim()) {
      try {
        const raw = JSON.parse(geoJsonText) as unknown;
        const extracted = extractValidBoundaryGeometries(raw);
        parsedBoundary = extracted[0].geometry;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Invalid GeoJSON polygon.');
        return;
      }
    }

    setIsSavingWard(true);
    const res = editingWard
      ? await wardService.updateWard(editingWard.id, {
          ward_number: wardNumber,
          ward_name: wardName,
          zone_id: wardZoneId,
          boundary_geojson: parsedBoundary,
          is_active: wardIsActive,
        })
      : await wardService.createWard({
          ward_number: wardNumber,
          ward_name: wardName,
          zone_id: wardZoneId,
          boundary_geojson: parsedBoundary,
          is_active: wardIsActive,
        });
    setIsSavingWard(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    toast.success(editingWard ? 'Ward details updated.' : 'Ward created successfully.');
    setShowWardForm(false);
    setEditingWard(null);
    refetch();
  };

  const handleQuickZoneChange = async (ward: Ward, nextZoneId: string) => {
    if (!nextZoneId || nextZoneId === ward.zone_id) return;
    const res = await wardService.updateWard(ward.id, { zone_id: nextZoneId });
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`Reassigned ${ward.ward_number} to selected zone.`);
    refetch();
  };

  const handleBulkGeoJsonImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const targetZone = bulkZoneId || zones[0]?.id;
    if (!targetZone) {
      toast.error('Create at least one zone before importing ward boundaries.');
      return;
    }

    setIsBulkImporting(true);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const features = extractValidBoundaryGeometries(parsed);
      let imported = 0;

      for (let i = 0; i < features.length; i += 1) {
        const { geometry, properties } = features[i];
        const rawCode =
          (typeof properties.ward_number === 'string' && properties.ward_number) ||
          (typeof properties.code === 'string' && properties.code) ||
          `W-IMP-${i + 1}`;
        const rawName =
          (typeof properties.ward_name === 'string' && properties.ward_name) ||
          (typeof properties.name === 'string' && properties.name) ||
          `Imported Ward ${i + 1}`;

        const res = await wardService.createWard({
          ward_number: rawCode,
          ward_name: rawName,
          zone_id: targetZone,
          boundary_geojson: geometry,
          is_active: true,
        });
        if (!res.error) imported += 1;
      }

      toast.success(`Imported ${imported} of ${features.length} ward boundary feature(s).`);
      refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to parse GeoJSON file.');
    } finally {
      setIsBulkImporting(false);
      if (bulkFileInputRef.current) bulkFileInputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Wards, Zones & GIS Map Management"
        description="Manage municipal zones, GeoJSON ward boundary polygons, and view live complaints geographically."
        badge={<Badge variant="navy">GIS Control</Badge>}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={refetch}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowZoneForm((prev) => !prev)}
            >
              <Layers className="h-4 w-4" />
              Add Zone
            </Button>
            <Button variant="accent" size="sm" onClick={openCreateWard}>
              <Plus className="h-4 w-4" />
              Add Ward
            </Button>
          </>
        }
      />

      {/* Geographic Coverage KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Active Zones / Wards</CardDescription>
            <CardTitle className="text-2xl">
              {zones.length} / {wards.length}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Geocoded Complaints</CardDescription>
            <CardTitle className="text-2xl text-teal-700">
              {coverage.withCoordinates}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Polygon Verified</CardDescription>
            <CardTitle className="text-2xl text-emerald-700">
              {coverage.verifiedLocations}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Needs Staff Verification</CardDescription>
            <CardTitle className="text-2xl text-amber-700">
              {coverage.needsVerification}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      {/* Add Zone Form */}
      {showZoneForm ? (
        <Card className="border-navy-200">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Create Municipal Zone</CardTitle>
              <CardDescription>Zones group municipal wards and supervisor jurisdictions.</CardDescription>
            </div>
            <Button variant="ghost" size="icon" onClick={() => setShowZoneForm(false)}>
              <X className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateZone} className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="zone-name">Zone Name</Label>
                <Input
                  id="zone-name"
                  value={zoneName}
                  onChange={(e) => setZoneName(e.target.value)}
                  placeholder="e.g. East Municipal Zone"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="zone-code">Zone Code</Label>
                <Input
                  id="zone-code"
                  value={zoneCode}
                  onChange={(e) => setZoneCode(e.target.value)}
                  placeholder="e.g. ZN-EAST"
                  required
                />
              </div>
              <div className="flex items-end">
                <Button type="submit" variant="primary" disabled={isSavingZone}>
                  <Save className="h-4 w-4" />
                  {isSavingZone ? 'Saving...' : 'Create Zone'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {/* Create / Edit Ward + GeoJSON Form */}
      {showWardForm ? (
        <Card className="border-teal-200 bg-teal-50/20">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>
                {editingWard ? `Edit Ward — ${editingWard.ward_number}` : 'Create Municipal Ward'}
              </CardTitle>
              <CardDescription>
                Assign ward to a zone and attach a GeoJSON Polygon or MultiPolygon boundary.
              </CardDescription>
            </div>
            <Button variant="ghost" size="icon" onClick={() => setShowWardForm(false)}>
              <X className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveWard} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ward-number">Ward Number</Label>
                  <Input
                    id="ward-number"
                    value={wardNumber}
                    onChange={(e) => setWardNumber(e.target.value)}
                    placeholder="e.g. W-07"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ward-name">Ward Name</Label>
                  <Input
                    id="ward-name"
                    value={wardName}
                    onChange={(e) => setWardName(e.target.value)}
                    placeholder="e.g. Indiranagar Ward"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ward-zone">Assigned Zone</Label>
                  <select
                    id="ward-zone"
                    value={wardZoneId}
                    onChange={(e) => setWardZoneId(e.target.value)}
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
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="ward-geojson">
                    Boundary GeoJSON (Polygon / MultiPolygon / Feature)
                  </Label>
                  <div>
                    <input
                      ref={geoFileInputRef}
                      type="file"
                      accept=".geojson,.json,application/geo+json,application/json"
                      className="hidden"
                      onChange={(e) => void handleGeoFileUpload(e)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => geoFileInputRef.current?.click()}
                    >
                      <FileUp className="h-3.5 w-3.5" />
                      Import .geojson File
                    </Button>
                  </div>
                </div>
                <textarea
                  id="ward-geojson"
                  rows={5}
                  value={geoJsonText}
                  onChange={(e) => setGeoJsonText(e.target.value)}
                  placeholder='{"type":"Polygon","coordinates":[[[77.585,12.970],[77.595,12.970],[77.595,12.980],[77.585,12.980],[77.585,12.970]]]}'
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={wardIsActive}
                    onChange={(e) => setWardIsActive(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-600"
                  />
                  Ward active for GIS routing
                </label>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" onClick={() => setShowWardForm(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="accent" disabled={isSavingWard}>
                    <Save className="h-4 w-4" />
                    {isSavingWard ? 'Saving...' : editingWard ? 'Update Ward' : 'Create Ward'}
                  </Button>
                </div>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {/* Boundary & Geographic Complaints Map */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Ward Boundary Polygons &amp; Geographic Complaint Distribution</CardTitle>
            <CardDescription>
              Live Leaflet OpenStreetMap rendering {wards.length} ward(s) and{' '}
              {coverage.withCoordinates} geocoded complaint(s).
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Target zone for bulk GeoJSON import"
              value={bulkZoneId || zones[0]?.id || ''}
              onChange={(e) => setBulkZoneId(e.target.value)}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-800"
            >
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  Import into: {z.zone_code}
                </option>
              ))}
            </select>
            <input
              ref={bulkFileInputRef}
              type="file"
              aria-label="Bulk Import FeatureCollection"
              accept=".geojson,.json,application/geo+json,application/json"
              className="hidden"
              onChange={(e) => void handleBulkGeoJsonImport(e)}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isBulkImporting || zones.length === 0}
              onClick={() => bulkFileInputRef.current?.click()}
            >
              <FileUp className="h-3.5 w-3.5" />
              {isBulkImporting ? 'Importing...' : 'Bulk Import GeoJSON'}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading ward boundaries and complaint map..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : (
            <CivicLocationMap
              wards={wards}
              complaints={complaints}
              complaintLinkPrefix=""
              zoom={13}
              heightClassName="h-[420px]"
            />
          )}
        </CardContent>
      </Card>

      {/* Wards Directory & Zone Assignment */}
      <Card>
        <CardHeader>
          <CardTitle>Municipal Wards &amp; Zone Assignments</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading wards..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : wards.length === 0 ? (
            <EmptyState
              icon={<MapIcon className="h-6 w-6 text-slate-400" />}
              title="No wards configured"
              description="Add a ward or import GeoJSON boundaries to enable coordinate-to-ward GIS lookup."
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {wards.map((ward) => {
                const count = coverage.byWardId[ward.id] ?? 0;
                const hasBoundary = Boolean(ward.boundary_geojson);
                return (
                  <div key={ward.id} className="space-y-2.5 rounded-lg border border-slate-200 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-teal-700">
                        {ward.ward_number}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant={hasBoundary ? 'success' : 'warning'}>
                          {hasBoundary ? 'GeoJSON Set' : 'No Polygon'}
                        </Badge>
                        <Badge variant={ward.is_active ? 'navy' : 'default'}>
                          {ward.is_active ? 'Active' : 'Inactive'}
                        </Badge>
                      </div>
                    </div>

                    <div>
                      <p className="font-semibold text-navy-900">{ward.ward_name}</p>
                      <p className="text-xs text-slate-500">
                        {count} mapped complaint(s)
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                      <select
                        aria-label={`Assign zone for ${ward.ward_number}`}
                        value={ward.zone_id}
                        onChange={(e) => void handleQuickZoneChange(ward, e.target.value)}
                        className="h-8 flex-1 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-800"
                      >
                        {zones.map((z) => (
                          <option key={z.id} value={z.id}>
                            {z.zone_name}
                          </option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => openEditWard(ward)}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
