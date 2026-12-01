import { useEffect, useMemo } from 'react';
import L from 'leaflet';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import {
  GeoJSON,
  MapContainer,
  Marker,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import { Link } from 'react-router-dom';
import type { Complaint, Ward } from '@/types';

// Ensure Leaflet default marker icons resolve reliably under Vite bundling
const defaultMarkerIcon = L.icon({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

L.Marker.prototype.options.icon = defaultMarkerIcon;

export interface CivicLocationMapProps {
  center?: [number, number];
  zoom?: number;
  selectedPosition?: [number, number] | null;
  interactive?: boolean;
  onLocationSelect?: (latitude: number, longitude: number) => void;
  wards?: Ward[];
  complaints?: Complaint[];
  complaintLinkPrefix?: string;
  heightClassName?: string;
}

const DEFAULT_CENTER: [number, number] = [12.975, 77.595];

function MapViewUpdater({ center, zoom }: { center: [number, number]; zoom: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView(center, zoom, { animate: true });
  }, [map, center, zoom]);
  return null;
}

function InteractiveMapEvents({
  onLocationSelect,
}: {
  onLocationSelect?: (latitude: number, longitude: number) => void;
}) {
  useMapEvents({
    click(event) {
      onLocationSelect?.(event.latlng.lat, event.latlng.lng);
    },
  });
  return null;
}

export function CivicLocationMap({
  center,
  zoom = 14,
  selectedPosition = null,
  interactive = false,
  onLocationSelect,
  wards = [],
  complaints = [],
  complaintLinkPrefix = '/citizen/complaints',
  heightClassName = 'h-80',
}: CivicLocationMapProps) {
  const resolvedCenter = useMemo<[number, number]>(() => {
    if (selectedPosition) return selectedPosition;
    if (center) return center;
    const firstWithCoords = complaints.find(
      (c) => typeof c.latitude === 'number' && typeof c.longitude === 'number',
    );
    if (firstWithCoords?.latitude && firstWithCoords?.longitude) {
      return [firstWithCoords.latitude, firstWithCoords.longitude];
    }
    return DEFAULT_CENTER;
  }, [selectedPosition, center, complaints]);

  const wardPolygons = useMemo(
    () =>
      wards.filter(
        (w) =>
          w.boundary_geojson &&
          typeof w.boundary_geojson === 'object' &&
          'type' in (w.boundary_geojson as Record<string, unknown>),
      ),
    [wards],
  );

  const mappedComplaints = useMemo(
    () =>
      complaints.filter(
        (c): c is Complaint & { latitude: number; longitude: number } =>
          typeof c.latitude === 'number' && typeof c.longitude === 'number',
      ),
    [complaints],
  );

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-200 bg-slate-100 ${heightClassName}`}
    >
      <MapContainer
        center={resolvedCenter}
        zoom={zoom}
        scrollWheelZoom={true}
        className="h-full w-full"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        <MapViewUpdater center={resolvedCenter} zoom={zoom} />

        {interactive ? <InteractiveMapEvents onLocationSelect={onLocationSelect} /> : null}

        {wardPolygons.map((ward) => (
          <GeoJSON
            key={ward.id}
            data={ward.boundary_geojson as GeoJSON.GeoJsonObject}
            style={{
              color: '#0d9488',
              weight: 2,
              fillColor: '#14b8a6',
              fillOpacity: 0.12,
            }}
          >
            <Popup>
              <div className="text-xs">
                <p className="font-semibold text-navy-900">
                  {ward.ward_number} — {ward.ward_name}
                </p>
                <p className="text-slate-600">{ward.zones?.zone_name ?? 'Municipal Zone'}</p>
              </div>
            </Popup>
          </GeoJSON>
        ))}

        {selectedPosition ? (
          <Marker
            position={selectedPosition}
            draggable={interactive}
            icon={defaultMarkerIcon}
            eventHandlers={{
              dragend(event) {
                const marker = event.target as L.Marker;
                const pos = marker.getLatLng();
                onLocationSelect?.(pos.lat, pos.lng);
              },
            }}
          >
            <Popup>
              <div className="text-xs">
                <p className="font-semibold text-navy-900">Selected Incident Location</p>
                <p className="font-mono text-slate-600">
                  {selectedPosition[0].toFixed(5)}, {selectedPosition[1].toFixed(5)}
                </p>
                {interactive ? (
                  <p className="mt-1 text-slate-500">Drag pin or click map to adjust</p>
                ) : null}
              </div>
            </Popup>
          </Marker>
        ) : null}

        {mappedComplaints.map((item) => (
          <Marker
            key={item.id}
            position={[item.latitude, item.longitude]}
            icon={defaultMarkerIcon}
          >
            <Popup>
              <div className="space-y-1 text-xs">
                <p className="font-mono font-semibold text-teal-700">{item.complaint_number}</p>
                <p className="font-semibold text-navy-900">{item.title}</p>
                <p className="capitalize text-slate-600">
                  {item.category} • {item.status.replace('_', ' ')}
                </p>
                {complaintLinkPrefix ? (
                  <Link
                    to={`${complaintLinkPrefix}/${item.id}`}
                    className="inline-block font-medium text-teal-600 underline"
                  >
                    View details
                  </Link>
                ) : null}
              </div>
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}
