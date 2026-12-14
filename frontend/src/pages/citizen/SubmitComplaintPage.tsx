import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Compass,
  Cpu,
  FilePlus2,
  HandHelping,
  ImagePlus,
  Loader2,
  MapPin,
  Search,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { PageHeader } from '@/components/common/PageHeader';
import { CivicLocationMap } from '@/components/maps/CivicLocationMap';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { validateImageUpload } from '@/lib/fileValidation';
import type { LocationSearchResult } from '@/lib/geocoding';
import {
  aiAnalysisService,
  type AnalyzeImagesResult,
  type AnalyzeTextResult,
} from '@/services/aiAnalysisService';
import {
  complaintService,
  type ProcessComplaintResult,
} from '@/services/complaintService';
import {
  duplicateService,
  type DuplicateCheckResult,
} from '@/services/duplicateService';
import {
  APPROXIMATE_LOCATION_ACCURACY_METERS,
  locationService,
  type WardResolutionSummary,
} from '@/services/locationService';
import { wardService } from '@/services/wardService';
import type { Complaint } from '@/types';

interface SelectedImageFile {
  id: string;
  file: File;
  previewUrl: string;
}

const STEPS = [
  { number: 1, title: 'Complaint Details' },
  { number: 2, title: 'Location' },
  { number: 3, title: 'Review' },
  { number: 4, title: 'Submit' },
] as const;

export function SubmitComplaintPage() {
  const { profile, session } = useAuth();
  const [step, setStep] = useState<number>(1);

  // Reference data from Supabase
  const categoriesQuery = useCallback(() => complaintService.listCategories(), []);
  const zonesQuery = useCallback(() => wardService.listZones(), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);

  const { data: categoriesData } = useAsyncQuery(categoriesQuery);
  const { data: zonesData } = useAsyncQuery(zonesQuery);
  const { data: wardsData } = useAsyncQuery(wardsQuery);

  const categories = useMemo(() => categoriesData ?? [], [categoriesData]);
  const zones = useMemo(() => zonesData ?? [], [zonesData]);
  const wards = useMemo(() => wardsData ?? [], [wardsData]);

  // Step 1: Details & Images
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedSubcategory, setSelectedSubcategory] = useState('');
  const [nlpAnalysis, setNlpAnalysis] = useState<AnalyzeTextResult | null>(null);
  const [nlpError, setNlpError] = useState<string | null>(null);
  const [isAnalyzingText, setIsAnalyzingText] = useState(false);
  const [images, setImages] = useState<SelectedImageFile[]>([]);
  const [imageAnalysis, setImageAnalysis] = useState<AnalyzeImagesResult | null>(null);
  const [imageAnalysisError, setImageAnalysisError] = useState<string | null>(null);
  const [isAnalyzingImages, setIsAnalyzingImages] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Step 2: Location (Option A: Live GPS or Option B: Manual Search / Map Pin / Ward)
  const [locationMode, setLocationMode] = useState<'live' | 'manual'>('live');
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [detectedAddressDetails, setDetectedAddressDetails] = useState<{
    street?: string | null;
    area?: string | null;
    city?: string | null;
    district?: string | null;
    state?: string | null;
  } | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState('');
  const [selectedWardId, setSelectedWardId] = useState('');
  const [isManualWardSelection, setIsManualWardSelection] = useState(false);
  const [locationSearchQuery, setLocationSearchQuery] = useState('');
  const [locationResults, setLocationResults] = useState<LocationSearchResult[]>([]);
  const [isSearchingLocation, setIsSearchingLocation] = useState(false);
  const [wardResolution, setWardResolution] = useState<WardResolutionSummary | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [isGeocoding, setIsGeocoding] = useState(false);
  const [gpsAccuracyMeters, setGpsAccuracyMeters] = useState<number | null>(null);
  const [gpsAccuracyWarning, setGpsAccuracyWarning] = useState<string | null>(null);
  const [locationHint, setLocationHint] = useState<string | null>(null);
  const [geocodeWarning, setGeocodeWarning] = useState<string | null>(null);

  // Step 3: Duplicate Check
  const [duplicateCheck, setDuplicateCheck] = useState<DuplicateCheckResult | null>(null);
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState(false);
  const [duplicateDismissed, setDuplicateDismissed] = useState(false);
  const [supportedComplaintNumber, setSupportedComplaintNumber] = useState<string | null>(null);
  const [isSupportingDuplicate, setIsSupportingDuplicate] = useState(false);

  // Step 4: Submission & AI Pipeline Status
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [createdComplaint, setCreatedComplaint] = useState<Complaint | null>(null);
  const [uploadedCount, setUploadedCount] = useState(0);
  const [pipelineResult, setPipelineResult] = useState<ProcessComplaintResult | null>(null);
  const [pipelineWarning, setPipelineWarning] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      images.forEach((img) => URL.revokeObjectURL(img.previewUrl));
    };
  }, [images]);

  const availableSubcategories = useMemo(() => {
    const match = categories.find((c) => c.category_name === selectedCategory);
    return match?.subcategories ?? [];
  }, [categories, selectedCategory]);

  const filteredWards = useMemo(
    () => (selectedZoneId ? wards.filter((w) => w.zone_id === selectedZoneId) : wards),
    [wards, selectedZoneId],
  );

  const selectedZone = useMemo(
    () => zones.find((z) => z.id === selectedZoneId) ?? null,
    [zones, selectedZoneId],
  );
  const selectedWard = useMemo(
    () => wards.find((w) => w.id === selectedWardId) ?? null,
    [wards, selectedWardId],
  );

  const addImageFiles = (fileList: FileList | null) => {
    if (!fileList) return;
    const accepted: SelectedImageFile[] = [];

    for (const file of Array.from(fileList)) {
      const check = validateImageUpload(file);
      if (!check.valid) {
        toast.error(check.error);
        continue;
      }
      accepted.push({
        id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
        file,
        previewUrl: URL.createObjectURL(file),
      });
    }

    if (accepted.length > 0) {
      setImages((prev) => [...prev, ...accepted]);
      setImageAnalysis(null);
      setImageAnalysisError(null);
    }
  };

  const removeImage = (id: string) => {
    setImages((prev) => {
      const target = prev.find((img) => img.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((img) => img.id !== id);
    });
    setImageAnalysis(null);
    setImageAnalysisError(null);
  };

  const handleAnalyzeImages = async () => {
    if (images.length === 0) {
      toast.error('Upload at least one photo to run visual inspection.');
      return;
    }

    setImageAnalysisError(null);
    setIsAnalyzingImages(true);
    const res = await aiAnalysisService.analyzeImages(images.map((item) => item.file));
    setIsAnalyzingImages(false);

    if (res.error || !res.data) {
      const msg = res.error ?? 'Computer vision service unavailable.';
      setImageAnalysisError(msg);
      toast.warning(msg);
      return;
    }

    setImageAnalysis(res.data);
    toast.success(`Analyzed ${res.data.total_images} photo(s) with OpenCV`);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    addImageFiles(event.dataTransfer.files);
  };

  const applyCoordinates = async (lat: number, lng: number) => {
    setLatitude(Number(lat.toFixed(6)));
    setLongitude(Number(lng.toFixed(6)));
    setGeocodeWarning(null);
    setIsGeocoding(true);
    const [geo, resolution] = await Promise.all([
      locationService.reverseGeocode(lat, lng),
      locationService.resolveWardAndZone(lat, lng, wards),
    ]);
    setIsGeocoding(false);

    if (geo.address) {
      setAddress(geo.address);
    } else {
      setGeocodeWarning(
        'Reverse geocoding could not resolve a street address for these coordinates. Keep your pinned coordinates and enter street/city details manually below.',
      );
    }
    if (geo.city) {
      setCity(geo.city);
    }
    if (geo.street || geo.area || geo.city || geo.district || geo.state) {
      setDetectedAddressDetails({
        street: geo.street,
        area: geo.area,
        city: geo.city,
        district: geo.district,
        state: geo.state,
      });
    } else {
      setDetectedAddressDetails(null);
    }

    setWardResolution(resolution);
    if (resolution.verified && resolution.wardId && resolution.zoneId) {
      setSelectedWardId(resolution.wardId);
      setSelectedZoneId(resolution.zoneId);
      setIsManualWardSelection(false);
      setLocationHint(null);
    } else if (!resolution.verified) {
      if (!isManualWardSelection) {
        setSelectedWardId('');
        setSelectedZoneId('');
      }
      setLocationHint(resolution.message);
    }
  };

  const handleUseCurrentGps = async () => {
    setLocationMode('live');
    setIsLocating(true);
    setLocationHint(null);
    setGeocodeWarning(null);
    setGpsAccuracyMeters(null);
    setGpsAccuracyWarning(null);
    const capture = await locationService.captureBrowserLocation();
    setIsLocating(false);

    if (capture.error || capture.latitude === null || capture.longitude === null) {
      const msg = capture.error ?? 'Unable to acquire GPS fix.';
      setLocationHint(msg);
      if (capture.permissionDenied) {
        setLocationMode('manual');
      }
      toast.warning(msg);
      return;
    }

    const accuracyMeters =
      typeof capture.accuracy === 'number' && Number.isFinite(capture.accuracy)
        ? Math.round(capture.accuracy)
        : null;
    const isApprox =
      Boolean(capture.isApproximate) ||
      (accuracyMeters !== null && accuracyMeters > APPROXIMATE_LOCATION_ACCURACY_METERS);
    setGpsAccuracyMeters(accuracyMeters);

    await applyCoordinates(capture.latitude, capture.longitude);

    if (isApprox && accuracyMeters !== null) {
      const approxKm = (accuracyMeters / 1000).toFixed(1);
      const warnMsg = `Approximate location detected (±${accuracyMeters} m / ~${approxKm} km, likely ISP or network-based). This may not match your actual street — please verify using Address Search (Option B) or click/drag the map pin.`;
      setGpsAccuracyWarning(warnMsg);
      toast.warning(
        `Approximate location detected (±${approxKm} km). Verify with address search or map pin.`,
      );
      return;
    }

    setGpsAccuracyWarning(null);
    toast.success('GPS location captured. You can drag the marker to refine.');
  };

  const handleSearchLocation = async () => {
    if (locationSearchQuery.trim().length < 3) {
      toast.error('Enter at least 3 characters to search a street or landmark.');
      return;
    }
    setIsSearchingLocation(true);
    const results = await locationService.searchAddress(locationSearchQuery);
    setIsSearchingLocation(false);
    setLocationResults(results);
    if (results.length === 0) {
      toast.info('No matching locations found. Try clicking the map or selecting a ward manually.');
    }
  };

  const handlePickSearchResult = async (item: LocationSearchResult) => {
    setLocationResults([]);
    setLocationSearchQuery(item.displayName);
    setAddress(item.displayName);
    if (item.city) setCity(item.city);
    setGpsAccuracyMeters(null);
    setGpsAccuracyWarning(null);
    await applyCoordinates(item.latitude, item.longitude);
  };

  const combinedAddress = useMemo(() => {
    const parts = [address.trim(), city.trim()].filter(Boolean);
    return parts.join(', ') || null;
  }, [address, city]);

  const validateStep1 = (): boolean => {
    const hasDescription = description.trim().length >= 5;
    const hasImages = images.length > 0;

    if (!hasDescription && !hasImages) {
      toast.error('Provide a detailed description (min 5 characters) or upload at least one photo.');
      return false;
    }
    if (hasDescription && description.trim().length < 10 && !hasImages) {
      toast.error('Please describe the issue in detail (at least 10 characters) or attach an image.');
      return false;
    }
    return true;
  };

  const validateStep2 = (): boolean => {
    const hasCoords = latitude !== null && longitude !== null;
    const hasManualLocation = Boolean(selectedZoneId || selectedWardId || address.trim() || city.trim());
    if (!hasCoords && !hasManualLocation) {
      toast.error('Provide a GPS/map pin or manually select your zone, ward, or address.');
      return false;
    }
    return true;
  };

  const handleAnalyzeText = async () => {
    setNlpError(null);
    if (title.trim().length < 3 || description.trim().length < 5) {
      toast.error('Enter a title (min 3 chars) and description (min 5 chars) to run AI classification.');
      return;
    }

    setIsAnalyzingText(true);
    const res = await aiAnalysisService.analyzeText({
      title: title.trim(),
      description: description.trim(),
    });
    setIsAnalyzingText(false);

    if (res.error || !res.data) {
      const msg = res.error ?? 'AI classification service unavailable.';
      setNlpError(msg);
      toast.warning(msg);
      return;
    }

    setNlpAnalysis(res.data);
    toast.success(`AI identified: ${res.data.predicted_category}`);
  };

  const runDuplicateCheck = async () => {
    if (description.trim().length < 5) {
      setDuplicateCheck(null);
      return;
    }
    setIsCheckingDuplicates(true);
    setDuplicateDismissed(false);
    const res = await duplicateService.checkDuplicates(
      {
        title: title.trim() || 'Visual civic issue report',
        description: description.trim(),
        category: selectedCategory || nlpAnalysis?.predicted_category || undefined,
        subcategory: selectedSubcategory || nlpAnalysis?.predicted_subcategory || undefined,
        latitude,
        longitude,
        ward_id: selectedWardId || null,
      },
      session?.access_token,
    );
    setIsCheckingDuplicates(false);
    if (res.data) {
      setDuplicateCheck(res.data);
    }
  };

  const handleSupportNearbyIncident = async (complaintNumber: string) => {
    if (!session?.access_token) {
      toast.error('You must be signed in to support an existing incident.');
      return;
    }

    setIsSupportingDuplicate(true);
    const res = await complaintService.corroborateComplaint(
      complaintNumber,
      `${title.trim()} — ${description.trim()}`,
      session.access_token,
    );
    setIsSupportingDuplicate(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    setSupportedComplaintNumber(complaintNumber);
    toast.success(`Added your supporting report to ${complaintNumber}.`);
  };

  const handleNextStep = () => {
    if (step === 1 && !validateStep1()) return;
    if (step === 2) {
      if (!validateStep2()) return;
      void runDuplicateCheck();
    }
    setStep((prev) => Math.min(4, prev + 1));
  };

  const handleSubmitComplaint = async () => {
    if (isSubmittingRef.current) return;
    if (!profile?.id) {
      toast.error('You must be signed in to submit a complaint.');
      return;
    }

    isSubmittingRef.current = true;
    setStep(4);
    setIsSubmitting(true);
    setSubmissionError(null);
    setCreatedComplaint(null);
    setPipelineResult(null);
    setPipelineWarning(null);
    setUploadedCount(0);

    try {
      const resolvedTitle =
        title.trim() ||
        (description.trim()
          ? description.trim().slice(0, 80)
          : 'Photo-reported civic issue');

      // Run CV analysis automatically on image submissions if user has not previewed CV yet
      let activeImageAnalysis = imageAnalysis;
      if (images.length > 0 && !activeImageAnalysis) {
        const cvRes = await aiAnalysisService.analyzeImages(images.map((item) => item.file));
        if (cvRes.data) {
          activeImageAnalysis = cvRes.data;
          setImageAnalysis(cvRes.data);
        }
      }

      // 1. Save complaint to Supabase (status/severity/department/officer controlled server-side)
      const createRes = await complaintService.createComplaint({
        citizen_id: profile.id,
        title: resolvedTitle,
        description: description.trim(),
        category: selectedCategory || 'Pending AI',
        subcategory: selectedSubcategory || null,
        latitude,
        longitude,
        address: combinedAddress,
        ward_id: selectedWardId || null,
        zone_id: selectedZoneId || null,
      });

      if (createRes.error || !createRes.data) {
        const errMsg = createRes.error ?? 'Failed to save complaint to Supabase.';
        setSubmissionError(errMsg);
        toast.error(errMsg);
        return;
      }

      const savedComplaint = createRes.data;
      setCreatedComplaint(savedComplaint);

      // 2. Upload images to Supabase Storage & link complaint_media rows
      let successUploads = 0;
      for (const img of images) {
        const uploadRes = await complaintService.uploadComplaintImage(
          savedComplaint.citizen_id || profile.id,
          savedComplaint.id,
          img.file,
        );
        if (uploadRes.error) {
          toast.warning(`Image "${img.file.name}" failed to upload: ${uploadRes.error}`);
        } else {
          successUploads += 1;
        }
      }
      setUploadedCount(successUploads);

      // 3. Trigger AI analysis, ward/zone identification & department routing on FastAPI
      if (session?.access_token) {
        const shouldSendImageEvidence =
          Boolean(activeImageAnalysis) &&
          (!description.trim() ||
            activeImageAnalysis?.predicted_image_category !== 'Uncertain');
        const imageEvidencePayload =
          shouldSendImageEvidence && activeImageAnalysis
            ? {
                image_category: activeImageAnalysis.predicted_image_category,
                image_confidence: activeImageAnalysis.image_confidence,
                visible_damage_indicators: activeImageAnalysis.visible_damage_indicators,
                image_usable_count: activeImageAnalysis.usable_images,
              }
            : undefined;
        const triageRes = imageEvidencePayload
          ? await complaintService.processComplaintPipeline(
              savedComplaint.id,
              session.access_token,
              imageEvidencePayload,
            )
          : await complaintService.processComplaintPipeline(
              savedComplaint.id,
              session.access_token,
            );
        if (triageRes.error || !triageRes.data) {
          setPipelineWarning(
            triageRes.error ??
              'Complaint saved, but automated AI triage service is currently unreachable.',
          );
        } else {
          setPipelineResult(triageRes.data);
        }
      } else {
        setPipelineWarning('Complaint saved; AI triage skipped without active session token.');
      }

      toast.success(`Complaint ${savedComplaint.complaint_number} submitted successfully!`);
    } catch (err) {
      const errMsg =
        err instanceof Error && err.message
          ? err.message
          : 'Unexpected error while saving complaint.';
      setCreatedComplaint(null);
      setSubmissionError(errMsg);
      toast.error(errMsg);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Submit Civic Complaint"
        description="Report a municipal issue with photos and optional GPS coordinates. AI analysis and department routing run automatically on submission."
        badge={<Badge variant="teal">Citizen Intake</Badge>}
        actions={
          <Link to="/citizen/complaints">
            <Button variant="outline" size="sm">
              My Complaints
            </Button>
          </Link>
        }
      />

      {/* Stepper */}
      <nav aria-label="Complaint submission progress" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STEPS.map((item) => {
          const isCurrent = step === item.number;
          const isCompleted = step > item.number || (item.number === 4 && Boolean(createdComplaint));
          return (
            <div
              key={item.number}
              className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm ${
                isCurrent
                  ? 'border-teal-600 bg-teal-50 text-navy-900 font-semibold'
                  : isCompleted
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900 font-medium'
                    : 'border-slate-200 bg-white text-slate-500'
              }`}
            >
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  isCurrent
                    ? 'bg-teal-600 text-white'
                    : isCompleted
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-200 text-slate-700'
                }`}
              >
                {item.number}
              </span>
              <span className="truncate">{item.title}</span>
            </div>
          );
        })}
      </nav>

      {/* Step 1: Complaint Details */}
      {step === 1 ? (
        <Card>
          <CardHeader>
            <CardTitle>Step 1: Complaint Details</CardTitle>
            <CardDescription>
              Describe the civic issue clearly. Category is optional — SmartCivic AI can classify it
              automatically.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="complaint-title">Complaint Title</Label>
              <Input
                id="complaint-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Deep pothole near Metro Gate 2 (optional for image-only)"
                maxLength={180}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="complaint-description">Detailed Description</Label>
              <textarea
                id="complaint-description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe what happened, landmark details, and any safety hazards — or leave blank if uploading evidence photos below..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
              />
              <p className="text-xs text-slate-500">
                Optional when uploading evidence photos below (text-only, image-only, or both are supported).
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="complaint-category">Category (Optional — AI Auto-Detect)</Label>
                <select
                  id="complaint-category"
                  value={selectedCategory}
                  onChange={(e) => {
                    setSelectedCategory(e.target.value);
                    setSelectedSubcategory('');
                  }}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                >
                  <option value="">Auto-identify category via SmartCivic AI</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.category_name}>
                      {cat.category_name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="complaint-subcategory">Subcategory (Optional)</Label>
                <select
                  id="complaint-subcategory"
                  value={selectedSubcategory}
                  onChange={(e) => setSelectedSubcategory(e.target.value)}
                  disabled={availableSubcategories.length === 0}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                >
                  <option value="">
                    {availableSubcategories.length > 0
                      ? 'Select subcategory (optional)'
                      : 'Select a category first'}
                  </option>
                  {availableSubcategories.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* AI Text Classification Preview (POST /analyze-text) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-navy-900">
                    <Cpu className="h-4 w-4 text-teal-600" />
                    SmartCivic NLP Classification Assistant
                  </p>
                  <p className="text-xs text-slate-500">
                    Preview predicted category, subcategory, keywords, and confidence from your text.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleAnalyzeText()}
                  disabled={isAnalyzingText}
                >
                  {isAnalyzingText ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600" />
                  ) : (
                    <Cpu className="h-3.5 w-3.5" />
                  )}
                  {isAnalyzingText ? 'Analyzing Text...' : 'Analyze with AI'}
                </Button>
              </div>

              {isAnalyzingText ? (
                <div className="flex items-center gap-2 rounded-lg border border-teal-100 bg-white px-3 py-2 text-xs text-teal-800">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600" />
                  Running SmartCivic NLP classification on your complaint text...
                </div>
              ) : null}

              {nlpError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
                >
                  {nlpError}
                </div>
              ) : null}

              {nlpAnalysis ? (
                <div className="space-y-3 rounded-lg border border-teal-200 bg-white p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-navy-900">
                        {nlpAnalysis.predicted_category}
                      </span>{' '}
                      <span className="text-slate-500">• {nlpAnalysis.predicted_subcategory}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge variant={nlpAnalysis.fallback_used ? 'warning' : 'teal'}>
                        {Math.round(nlpAnalysis.confidence * 100)}% confidence
                      </Badge>
                      <Badge variant="outline">{nlpAnalysis.model_type}</Badge>
                    </div>
                  </div>
                  <p className="text-slate-600">{nlpAnalysis.reason}</p>
                  {nlpAnalysis.keywords.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-slate-500">Keywords:</span>
                      {nlpAnalysis.keywords.map((kw) => (
                        <Badge key={kw} variant="default">
                          {kw}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                  {nlpAnalysis.alternative_categories.length > 0 ? (
                    <p className="text-slate-500">
                      Alternatives:{' '}
                      {nlpAnalysis.alternative_categories
                        .map((alt) => `${alt.category} (${Math.round(alt.confidence * 100)}%)`)
                        .join(', ')}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Drag and drop multi-image upload */}
            <div className="space-y-2">
              <Label>Evidence Photos (Optional, Multiple JPG/PNG/WebP up to 10 MB)</Label>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                  isDragging
                    ? 'border-teal-500 bg-teal-50'
                    : 'border-slate-300 bg-slate-50/70 hover:border-teal-400'
                }`}
              >
                <UploadCloud className="mb-2 h-8 w-8 text-teal-600" />
                <p className="text-sm font-medium text-navy-900">
                  Drag and drop photos here, or browse files
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Multiple images supported • Max 10 MB per file
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  aria-label="Upload complaint images"
                  className="hidden"
                  onChange={(e) => addImageFiles(e.target.files)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <ImagePlus className="h-4 w-4" />
                  Choose Images
                </Button>
              </div>

              {images.length > 0 ? (
                <div className="space-y-3 pt-2">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {images.map((img) => (
                      <div
                        key={img.id}
                        className="group relative overflow-hidden rounded-lg border border-slate-200 bg-white"
                      >
                        <img
                          src={img.previewUrl}
                          alt={img.file.name}
                          className="h-28 w-full object-cover"
                        />
                        <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[11px] text-slate-600">
                          <span className="truncate">{img.file.name}</span>
                          <button
                            type="button"
                            onClick={() => removeImage(img.id)}
                            aria-label={`Remove ${img.file.name}`}
                            className="rounded p-1 text-red-600 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-navy-900">
                          Visual Quality &amp; Damage Evidence Check
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Check photo clarity, lighting, and OpenCV surface indicators before submitting.
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleAnalyzeImages()}
                        disabled={isAnalyzingImages}
                      >
                        {isAnalyzingImages ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Cpu className="h-3.5 w-3.5" />
                        )}
                        {isAnalyzingImages ? 'Inspecting Photos...' : 'Analyze Photos with CV'}
                      </Button>
                    </div>

                    {isAnalyzingImages ? (
                      <div className="flex items-center gap-2 rounded-lg border border-teal-100 bg-white px-3 py-2 text-xs text-teal-800">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600" />
                        Inspecting uploaded photo evidence with SmartCivic OpenCV service...
                      </div>
                    ) : null}

                    {imageAnalysisError ? (
                      <div
                        role="alert"
                        className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
                      >
                        {imageAnalysisError}
                      </div>
                    ) : null}

                    {imageAnalysis ? (
                      <div className="space-y-2.5 rounded-lg border border-slate-200 bg-white p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-navy-900">
                            Image Category: {imageAnalysis.predicted_image_category}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Badge variant={imageAnalysis.fallback_used ? 'warning' : 'teal'}>
                              {imageAnalysis.image_confidence !== null
                                ? `${Math.round(imageAnalysis.image_confidence * 100)}% confidence`
                                : 'Confidence: Uncertain'}
                            </Badge>
                            <Badge variant="outline">
                              {imageAnalysis.usable_images}/{imageAnalysis.total_images} usable
                            </Badge>
                          </div>
                        </div>
                        <p className="text-slate-600">{imageAnalysis.image_analysis_summary}</p>
                        {imageAnalysis.visible_damage_indicators.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {imageAnalysis.visible_damage_indicators.map((ind) => (
                              <Badge key={ind} variant="default">
                                {ind}
                              </Badge>
                            ))}
                          </div>
                        ) : null}
                        <div className="space-y-1 border-t border-slate-100 pt-2">
                          {imageAnalysis.results.map((item) => (
                            <div
                              key={item.filename}
                              className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600"
                            >
                              <span className="font-medium text-navy-900">{item.filename}</span>
                              <span>
                                {item.quality_metrics.original_width}×
                                {item.quality_metrics.original_height} • Blur:{' '}
                                {item.quality_metrics.is_blurred ? 'Blurred' : 'Sharp'} • Light:{' '}
                                {item.quality_metrics.is_too_dark
                                  ? 'Too Dark'
                                  : item.quality_metrics.is_overexposed
                                    ? 'Overexposed'
                                    : 'OK'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="flex justify-end pt-2">
              <Button type="button" variant="accent" onClick={handleNextStep}>
                Continue to Location
                <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Step 2: Location */}
      {step === 2 ? (
        <Card>
          <CardHeader>
            <CardTitle>Step 2: Incident Location</CardTitle>
            <CardDescription>
              Choose Option A (Live GPS Location) or Option B (Manual Address Search &amp; Interactive
              Map Pin). Both methods verify your ward &amp; zone against official GeoJSON boundaries.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {/* Two explicit location selection cards (Option A & Option B) */}
            <div className="grid gap-4 md:grid-cols-2">
              <div
                onClick={() => setLocationMode('live')}
                className={`rounded-xl border p-4 transition-colors ${
                  locationMode === 'live'
                    ? 'border-teal-500 bg-teal-50/40'
                    : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">
                  Option A: Use Live Location
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Request browser GPS permission to detect coordinates, resolve your street address,
                  and match ward/zone boundaries. You can still drag the map pin to adjust.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => void handleUseCurrentGps()}
                    disabled={isLocating}
                  >
                    {isLocating ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Compass className="h-4 w-4" />
                    )}
                    {isLocating ? 'Acquiring GPS...' : 'Use My Current Location'}
                  </Button>
                  {latitude !== null && longitude !== null ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setLatitude(null);
                        setLongitude(null);
                        setWardResolution(null);
                        setGeocodeWarning(null);
                        setGpsAccuracyMeters(null);
                        setGpsAccuracyWarning(null);
                      }}
                    >
                      Clear Pin
                    </Button>
                  ) : null}
                </div>
              </div>

              <div
                onClick={() => setLocationMode('manual')}
                className={`rounded-xl border p-4 transition-colors ${
                  locationMode === 'manual'
                    ? 'border-teal-500 bg-teal-50/40'
                    : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <p className="text-xs font-semibold uppercase tracking-wide text-navy-900">
                  Option B: Select Location Manually
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Search a landmark/street below, click or drag the marker on the map, or enter
                  your address and ward manually.
                </p>
                <div className="mt-3 space-y-2">
                  <Label htmlFor="location-search" className="text-xs">
                    Search Address or Landmark
                  </Label>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
                      <Input
                        id="location-search"
                        value={locationSearchQuery}
                        onChange={(e) => {
                          setLocationMode('manual');
                          setLocationSearchQuery(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSearchLocation();
                          }
                        }}
                        placeholder="Search street, intersection, or landmark..."
                        className="pl-9"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void handleSearchLocation()}
                      disabled={isSearchingLocation}
                    >
                      {isSearchingLocation ? 'Searching...' : 'Search'}
                    </Button>
                  </div>
                </div>
              </div>
            </div>

            {locationResults.length > 0 ? (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white text-xs shadow-xs">
                {locationResults.map((item, idx) => (
                  <li key={`${item.latitude}-${item.longitude}-${idx}`}>
                    <button
                      type="button"
                      onClick={() => {
                        setLocationMode('manual');
                        void handlePickSearchResult(item);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50"
                    >
                      <span className="truncate font-medium text-navy-900">
                        {item.displayName}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-slate-400">
                        {item.latitude.toFixed(4)}, {item.longitude.toFixed(4)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              {latitude !== null && longitude !== null ? (
                <Badge
                  variant={
                    gpsAccuracyMeters !== null &&
                    gpsAccuracyMeters > APPROXIMATE_LOCATION_ACCURACY_METERS
                      ? 'warning'
                      : 'teal'
                  }
                >
                  <MapPin className="h-3 w-3" />
                  {latitude.toFixed(5)}, {longitude.toFixed(5)}
                  {gpsAccuracyMeters !== null
                    ? gpsAccuracyMeters > APPROXIMATE_LOCATION_ACCURACY_METERS
                      ? ` • ±${gpsAccuracyMeters} m (~${(gpsAccuracyMeters / 1000).toFixed(1)} km) • Approximate Location`
                      : ` • ±${gpsAccuracyMeters} m • GPS`
                    : ''}
                </Badge>
              ) : (
                <span className="text-xs text-slate-500">
                  No GPS coordinates pinned yet (use Option A above, search, click map, or fill
                  manual zone/ward below).
                </span>
              )}
              {isGeocoding ? (
                <span className="inline-flex items-center gap-1 text-xs text-teal-700">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Resolving address &amp; ward polygon...
                </span>
              ) : null}
            </div>

            {gpsAccuracyWarning ? (
              <div
                role="alert"
                data-testid="gps-accuracy-warning"
                className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
              >
                {gpsAccuracyWarning}
              </div>
            ) : null}

            {geocodeWarning ? (
              <div
                role="status"
                className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              >
                {geocodeWarning}
              </div>
            ) : null}

            {wardResolution ? (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  wardResolution.verified
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                <span className="font-semibold">
                  {wardResolution.verified
                    ? `GIS Ward Verified (${wardResolution.wardCode} — ${wardResolution.wardName}, ${wardResolution.zoneName ?? ''})`
                    : wardResolution.status === 'unverified_no_boundaries'
                      ? 'Ward identification pending — Manual Ward Selection Available'
                      : 'Location Unverified — Manual Ward Selection / Staff Verification'}
                </span>
                <p className="mt-0.5">{wardResolution.message}</p>
              </div>
            ) : null}

            {detectedAddressDetails ? (
              <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50/80 p-3 text-xs sm:grid-cols-3 lg:grid-cols-5">
                <div>
                  <span className="font-semibold text-slate-500">Street / Road:</span>{' '}
                  <span className="text-navy-900">{detectedAddressDetails.street || '—'}</span>
                </div>
                <div>
                  <span className="font-semibold text-slate-500">Area / Locality:</span>{' '}
                  <span className="text-navy-900">{detectedAddressDetails.area || '—'}</span>
                </div>
                <div>
                  <span className="font-semibold text-slate-500">City / Municipality:</span>{' '}
                  <span className="text-navy-900">{detectedAddressDetails.city || '—'}</span>
                </div>
                <div>
                  <span className="font-semibold text-slate-500">District:</span>{' '}
                  <span className="text-navy-900">{detectedAddressDetails.district || '—'}</span>
                </div>
                <div>
                  <span className="font-semibold text-slate-500">State:</span>{' '}
                  <span className="text-navy-900">{detectedAddressDetails.state || '—'}</span>
                </div>
              </div>
            ) : null}

            {locationHint && !wardResolution ? (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {locationHint}
              </p>
            ) : null}

            <CivicLocationMap
              interactive={true}
              selectedPosition={
                latitude !== null && longitude !== null ? [latitude, longitude] : null
              }
              wards={wards}
              onLocationSelect={(lat, lng) => {
                setGpsAccuracyMeters(null);
                setGpsAccuracyWarning(null);
                void applyCoordinates(lat, lng);
              }}
              heightClassName="h-72"
            />

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="location-city">City / Municipality</Label>
                <Input
                  id="location-city"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g. Bengaluru"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="location-address">Street Address / Landmark</Label>
                <Input
                  id="location-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Street, intersection, or nearby landmark"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="location-zone">Zone (Manual Selection)</Label>
                <select
                  id="location-zone"
                  value={selectedZoneId}
                  onChange={(e) => {
                    setSelectedZoneId(e.target.value);
                    setSelectedWardId('');
                    setIsManualWardSelection(false);
                  }}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                >
                  <option value="">Auto-detect or select zone</option>
                  {zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.zone_name} ({z.zone_code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="location-ward">Ward (Manual Selection)</Label>
                <select
                  id="location-ward"
                  value={selectedWardId}
                  onChange={(e) => {
                    const nextWardId = e.target.value;
                    setSelectedWardId(nextWardId);
                    setIsManualWardSelection(Boolean(nextWardId));
                    const w = wards.find((item) => item.id === nextWardId);
                    if (w) {
                      setSelectedZoneId(w.zone_id);
                    }
                  }}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                >
                  <option value="">Auto-detect or select ward</option>
                  {filteredWards.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.ward_number} — {w.ward_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex justify-between pt-2">
              <Button type="button" variant="outline" onClick={() => setStep(1)}>
                <ArrowLeft className="h-4 w-4" />
                Back
              </Button>
              <Button type="button" variant="accent" onClick={handleNextStep}>
                Review Complaint
                <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Step 3: Review */}
      {step === 3 ? (
        <Card>
          <CardHeader>
            <CardTitle>Step 3: Review Before Submission</CardTitle>
            <CardDescription>
              Verify your description, photos, location, and category before submitting. Severity and
              department routing are automatically assigned after submission.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {isCheckingDuplicates ? (
              <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin text-teal-600" />
                Checking nearby complaints for similar active incidents...
              </div>
            ) : supportedComplaintNumber ? (
              <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                <p className="font-semibold">
                  You supported existing incident {supportedComplaintNumber}
                </p>
                <p className="text-xs text-emerald-800">
                  Your observation has been attached to the primary complaint instead of creating a
                  separate duplicate ticket.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Link to="/citizen/complaints">
                    <Button variant="primary" size="sm">
                      Go to My Complaints
                    </Button>
                  </Link>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setSupportedComplaintNumber(null)}
                  >
                    Submit as New Complaint Anyway
                  </Button>
                </div>
              </div>
            ) : duplicateCheck?.has_potential_duplicates && !duplicateDismissed ? (
              <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-amber-950">
                      Similar Incident Already Exists Nearby
                    </p>
                    <p className="text-xs text-amber-800">
                      Support an existing primary incident to prioritize repair, or continue if yours
                      is a separate issue.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setDuplicateDismissed(true)}
                  >
                    Continue with New Complaint
                  </Button>
                </div>

                <div className="space-y-2">
                  {duplicateCheck.candidates.map((cand) => (
                    <div
                      key={cand.complaint_id}
                      className="flex flex-col justify-between gap-2 rounded-lg border border-amber-200 bg-white p-3 text-xs sm:flex-row sm:items-center"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-semibold text-teal-700">
                            {cand.complaint_number}
                          </span>
                          <Badge variant={cand.match_level === 'high' ? 'warning' : 'outline'}>
                            {Math.round(cand.similarity_score * 100)}% match
                          </Badge>
                          {cand.distance_meters !== null && cand.distance_meters !== undefined ? (
                            <span className="text-slate-500">
                              {Math.round(cand.distance_meters)}m away
                            </span>
                          ) : null}
                        </div>
                        <p className="font-medium text-navy-900">{cand.title}</p>
                        <p className="text-slate-500">{cand.reasons.join(' • ')}</p>
                      </div>
                      <Button
                        type="button"
                        variant="accent"
                        size="sm"
                        disabled={isSupportingDuplicate}
                        onClick={() => void handleSupportNearbyIncident(cand.complaint_number)}
                      >
                        <HandHelping className="h-3.5 w-3.5" />
                        Support Existing Incident
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <p className="text-xs font-medium uppercase text-slate-400">Title</p>
                <p className="mt-1 text-base font-semibold text-navy-900">
                  {title.trim() || 'Civic Issue Report (Visual Evidence)'}
                </p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-xs font-medium uppercase text-slate-400">Description</p>
                <p className="mt-1 whitespace-pre-line text-sm text-slate-700">
                  {description.trim() || 'Image-only submission (no text description provided)'}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Selected Category</p>
                <p className="mt-1 text-sm font-medium text-navy-900">
                  {selectedCategory || 'Auto-identify via SmartCivic AI'}
                  {selectedSubcategory ? ` • ${selectedSubcategory}` : ''}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Location</p>
                <p className="mt-1 text-sm text-slate-700">
                  {combinedAddress || 'Address not specified'}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {latitude !== null && longitude !== null
                    ? `GPS: ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`
                    : 'GPS not provided'}
                  {selectedZone ? ` • ${selectedZone.zone_name}` : ''}
                  {selectedWard ? ` • ${selectedWard.ward_number} (${selectedWard.ward_name})` : ''}
                </p>
              </div>
              {nlpAnalysis || imageAnalysis ? (
                <div className="grid gap-3 rounded-lg border border-slate-200 bg-white p-3 text-xs sm:col-span-2 sm:grid-cols-2">
                  <div>
                    <p className="font-semibold uppercase text-slate-400">Text NLP Preview</p>
                    {nlpAnalysis ? (
                      <p className="mt-1 text-navy-900">
                        <span className="font-semibold">{nlpAnalysis.predicted_category}</span> •{' '}
                        {nlpAnalysis.predicted_subcategory} (
                        {Math.round(nlpAnalysis.confidence * 100)}% confidence)
                      </p>
                    ) : (
                      <p className="mt-1 text-slate-500">Not run in Step 1 (runs automatically on submit if text provided).</p>
                    )}
                  </div>
                  <div>
                    <p className="font-semibold uppercase text-slate-400">Image CV Preview</p>
                    {imageAnalysis ? (
                      <p className="mt-1 text-navy-900">
                        <span className="font-semibold">{imageAnalysis.predicted_image_category}</span>{' '}
                        (
                        {imageAnalysis.image_confidence !== null
                          ? `${Math.round(imageAnalysis.image_confidence * 100)}% confidence`
                          : 'Uncertain — OpenCV quality/feature indicators only'}
                        )
                      </p>
                    ) : (
                      <p className="mt-1 text-slate-500">No photo CV preview run.</p>
                    )}
                  </div>
                </div>
              ) : null}
            </div>

            <div>
              <p className="mb-2 text-xs font-medium uppercase text-slate-400">
                Uploaded Images ({images.length})
              </p>
              {images.length === 0 ? (
                <p className="text-sm text-slate-500">No photos attached.</p>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {images.map((img) => (
                    <div
                      key={img.id}
                      className="overflow-hidden rounded-lg border border-slate-200 bg-white"
                    >
                      <img
                        src={img.previewUrl}
                        alt={img.file.name}
                        className="h-24 w-full object-cover"
                      />
                      <p className="truncate px-2 py-1 text-[11px] text-slate-600">
                        {img.file.name}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-between pt-2">
              <Button type="button" variant="outline" onClick={() => setStep(2)}>
                <ArrowLeft className="h-4 w-4" />
                Edit Location
              </Button>
              <Button
                type="button"
                variant="accent"
                onClick={() => void handleSubmitComplaint()}
                disabled={isSubmitting}
              >
                <FilePlus2 className="h-4 w-4" />
                Submit Complaint
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Step 4: Submit Result */}
      {step === 4 ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {isSubmitting
                ? 'Submitting & Running Automated Triage...'
                : submissionError || !createdComplaint
                  ? 'Submission Failed'
                  : 'Complaint Submitted Successfully'}
            </CardTitle>
            <CardDescription>
              {isSubmitting
                ? 'Saving complaint record, uploading media, and triggering AI analysis & routing.'
                : submissionError || !createdComplaint
                  ? 'Your complaint could not be saved. Review the database error below and try again.'
                  : 'Your grievance has been recorded in SmartCivic AI.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {isSubmitting ? (
              <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
                <Loader2 className="h-8 w-8 animate-spin text-teal-600" />
                <p className="text-sm font-medium text-navy-900">
                  Processing submission, storage upload, ward lookup, and department routing...
                </p>
              </div>
            ) : submissionError ? (
              <div className="space-y-4">
                <div
                  className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
                  role="alert"
                >
                  {submissionError}
                </div>
                <Button type="button" variant="outline" onClick={() => setStep(3)}>
                  Back to Review
                </Button>
              </div>
            ) : createdComplaint ? (
              <div className="space-y-5">
                <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" />
                  <div>
                    <p className="text-sm font-semibold text-emerald-950">
                      Submission Confirmed
                    </p>
                    <p className="mt-1 text-sm text-emerald-900">
                      Complaint Reference ID:{' '}
                      <span className="font-mono text-base font-bold">
                        {createdComplaint.complaint_number}
                      </span>
                    </p>
                    <p className="mt-1 text-xs text-emerald-800">
                      Uploaded {uploadedCount} of {images.length} attachment(s) to Supabase Storage.
                    </p>
                  </div>
                </div>

                {pipelineResult ? (
                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <p className="text-xs font-medium uppercase text-slate-400">AI Category</p>
                        <p className="mt-1 text-sm font-semibold text-navy-900">
                          {pipelineResult.category}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-medium uppercase text-slate-400">Priority</p>
                        <p className="mt-1 text-sm font-semibold text-navy-900">
                          {pipelineResult.severity}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-medium uppercase text-slate-400">Ward / Zone</p>
                        <p className="mt-1 text-sm font-semibold text-navy-900">
                          {pipelineResult.ward_code || 'Pending'}{' '}
                          {pipelineResult.zone_code ? `(${pipelineResult.zone_code})` : ''}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-medium uppercase text-slate-400">
                          Assigned Department
                        </p>
                        <p className="mt-1 text-sm font-semibold text-teal-700">
                          {pipelineResult.assigned_department_name ||
                            pipelineResult.assigned_department_code ||
                            'Queued for routing'}
                        </p>
                      </div>
                    </div>
                    {(pipelineResult.text_predicted_category ||
                      pipelineResult.image_predicted_category) ? (
                      <div className="grid gap-2 border-t border-slate-200 pt-2.5 text-xs text-slate-600 sm:grid-cols-2">
                        {pipelineResult.text_predicted_category ? (
                          <div>
                            <span className="font-semibold text-slate-700">Text NLP:</span>{' '}
                            {pipelineResult.text_predicted_category}
                            {typeof pipelineResult.text_confidence === 'number'
                              ? ` (${Math.round(pipelineResult.text_confidence * 100)}%)`
                              : ''}
                          </div>
                        ) : null}
                        {pipelineResult.image_predicted_category ? (
                          <div>
                            <span className="font-semibold text-slate-700">Image CV:</span>{' '}
                            {pipelineResult.image_predicted_category}
                            {typeof pipelineResult.image_confidence === 'number'
                              ? ` (${Math.round(pipelineResult.image_confidence * 100)}%)`
                              : ' (Uncertain — manual/text used)'}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : pipelineWarning ? (
                  <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                    <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <span>{pipelineWarning}</span>
                  </div>
                ) : null}

                <div className="flex flex-wrap gap-3">
                  <Link to={`/citizen/complaints/${createdComplaint.id}`}>
                    <Button variant="primary">Track This Complaint</Button>
                  </Link>
                  <Link to="/citizen/complaints">
                    <Button variant="outline">View My Complaints</Button>
                  </Link>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
