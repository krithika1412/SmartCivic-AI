import type { UserRole } from '@/types';

export const APP_NAME = 'SmartCivic AI';
export const APP_TAGLINE = 'AI-Based Smart Complaint Management & Automated Department Routing';

export const ROLE_LABELS: Record<UserRole, string> = {
  citizen: 'Citizen',
  officer: 'Field Officer',
  department_head: 'Department Head',
  supervisor: 'Zone Supervisor',
  admin: 'System Administrator',
};

export const ROLE_HOME_ROUTE: Record<UserRole, string> = {
  citizen: '/citizen',
  officer: '/officer',
  department_head: '/department',
  supervisor: '/supervisor',
  admin: '/admin',
};

export interface NavItemConfig {
  label: string;
  to: string;
  iconName:
    | 'LayoutDashboard'
    | 'FilePlus2'
    | 'ClipboardList'
    | 'MapPin'
    | 'ShieldCheck'
    | 'Building2'
    | 'Map'
    | 'Users'
    | 'BarChart3'
    | 'Bell'
    | 'UserCircle'
    | 'AlertTriangle';
  roles: UserRole[];
}

export const SIDEBAR_NAV_ITEMS: NavItemConfig[] = [
  // Citizen routes
  {
    label: 'Citizen Overview',
    to: '/citizen',
    iconName: 'LayoutDashboard',
    roles: ['citizen'],
  },
  {
    label: 'Submit Complaint',
    to: '/citizen/submit',
    iconName: 'FilePlus2',
    roles: ['citizen'],
  },
  {
    label: 'My Complaints',
    to: '/citizen/complaints',
    iconName: 'ClipboardList',
    roles: ['citizen'],
  },
  {
    label: 'Civic Ward Map',
    to: '/citizen/map',
    iconName: 'MapPin',
    roles: ['citizen'],
  },

  // Officer routes
  {
    label: 'Officer Dashboard',
    to: '/officer',
    iconName: 'LayoutDashboard',
    roles: ['officer'],
  },
  {
    label: 'Assigned Queue',
    to: '/officer/queue',
    iconName: 'ClipboardList',
    roles: ['officer'],
  },
  {
    label: 'Field Map',
    to: '/officer/map',
    iconName: 'MapPin',
    roles: ['officer'],
  },

  // Department Head routes
  {
    label: 'Department Overview',
    to: '/department',
    iconName: 'Building2',
    roles: ['department_head'],
  },
  {
    label: 'Department Queue',
    to: '/department/complaints',
    iconName: 'ClipboardList',
    roles: ['department_head'],
  },
  {
    label: 'Department Analytics',
    to: '/department/analytics',
    iconName: 'BarChart3',
    roles: ['department_head'],
  },
  {
    label: 'Department GIS Map',
    to: '/department/gis',
    iconName: 'MapPin',
    roles: ['department_head'],
  },

  // Supervisor routes
  {
    label: 'Supervisor Console',
    to: '/supervisor',
    iconName: 'ShieldCheck',
    roles: ['supervisor'],
  },
  {
    label: 'Verification Queue',
    to: '/supervisor/verifications',
    iconName: 'ClipboardList',
    roles: ['supervisor'],
  },
  {
    label: 'Escalations Queue',
    to: '/supervisor/escalations',
    iconName: 'AlertTriangle',
    roles: ['supervisor'],
  },
  {
    label: 'Zone GIS Hotspots',
    to: '/supervisor/gis',
    iconName: 'MapPin',
    roles: ['supervisor'],
  },
  {
    label: 'Zone Analytics',
    to: '/supervisor/analytics',
    iconName: 'BarChart3',
    roles: ['supervisor'],
  },

  // Admin routes
  {
    label: 'Admin Control Center',
    to: '/admin',
    iconName: 'ShieldCheck',
    roles: ['admin'],
  },
  {
    label: 'Complaints Audit',
    to: '/admin/complaints',
    iconName: 'ClipboardList',
    roles: ['admin'],
  },
  {
    label: 'Departments & SLA',
    to: '/admin/departments',
    iconName: 'Building2',
    roles: ['admin'],
  },
  {
    label: 'Wards & Zones',
    to: '/admin/wards',
    iconName: 'Map',
    roles: ['admin'],
  },
  {
    label: 'User & Role Access',
    to: '/admin/users',
    iconName: 'Users',
    roles: ['admin'],
  },
  {
    label: 'Test Credentials',
    to: '/admin/test-credentials',
    iconName: 'ShieldCheck',
    roles: ['admin'],
  },
  {
    label: 'AI & SLA Settings',
    to: '/admin/ai-settings',
    iconName: 'ShieldCheck',
    roles: ['admin'],
  },
  {
    label: 'GIS Hotspot Map',
    to: '/admin/gis',
    iconName: 'MapPin',
    roles: ['admin'],
  },
  {
    label: 'City Analytics',
    to: '/admin/analytics',
    iconName: 'BarChart3',
    roles: ['admin'],
  },

  // Shared authenticated utility routes
  {
    label: 'Notifications',
    to: '/notifications',
    iconName: 'Bell',
    roles: ['citizen', 'officer', 'department_head', 'supervisor', 'admin'],
  },
  {
    label: 'My Profile',
    to: '/profile',
    iconName: 'UserCircle',
    roles: ['citizen', 'officer', 'department_head', 'supervisor', 'admin'],
  },
];
