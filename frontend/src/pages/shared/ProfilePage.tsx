import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, RefreshCw, Save, UserCircle } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { ROLE_LABELS } from '@/lib/constants';
import { formatDateTime } from '@/lib/utils';
import { authService } from '@/services/authService';
import type { OfficerAvailability } from '@/types';

const AVAILABILITY_OPTIONS: OfficerAvailability[] = ['available', 'busy', 'on_leave', 'offline'];

export function ProfilePage() {
  const { profile, refreshProfile } = useAuth();

  const [fullName, setFullName] = useState(profile?.full_name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [availability, setAvailability] = useState<OfficerAvailability>(
    profile?.officer?.availability_status ?? 'available',
  );
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);

  useEffect(() => {
    setFullName(profile?.full_name ?? '');
    setPhone(profile?.phone ?? '');
    if (profile?.officer?.availability_status) {
      setAvailability(profile.officer.availability_status);
    }
  }, [profile]);

  const handleRefresh = async () => {
    await refreshProfile();
    toast.success('Profile synced with Supabase');
  };

  const handleSaveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (!profile?.id) return;
    if (!fullName.trim()) {
      toast.error('Full name cannot be empty.');
      return;
    }

    setIsSavingProfile(true);
    const profileRes = await authService.updateProfile(profile.id, {
      fullName: fullName.trim(),
      phone: phone.trim() || null,
    });

    if (profileRes.error) {
      setIsSavingProfile(false);
      toast.error(profileRes.error);
      return;
    }

    if (profile.officer) {
      const availRes = await authService.updateOfficerAvailability(profile.id, availability);
      if (availRes.error) {
        setIsSavingProfile(false);
        toast.error(availRes.error);
        return;
      }
    }

    await refreshProfile();
    setIsSavingProfile(false);
    toast.success('Profile updated successfully');
  };

  const handleUpdatePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword.length < 6) {
      toast.error('Password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('Passwords do not match.');
      return;
    }

    setIsUpdatingPassword(true);
    const res = await authService.updatePassword(newPassword);
    setIsUpdatingPassword(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    setNewPassword('');
    setConfirmPassword('');
    toast.success('Password updated successfully');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="My Profile"
        description="Manage your contact details, account security, and verified municipal role."
        actions={
          <Button variant="outline" size="sm" onClick={handleRefresh}>
            <RefreshCw className="h-3.5 w-3.5" />
            Sync Profile
          </Button>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-navy-800 text-white">
              <UserCircle className="h-6 w-6 text-teal-300" />
            </div>
            <div>
              <CardTitle>{profile?.full_name ?? 'User'}</CardTitle>
              <CardDescription>{profile?.email}</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-5 border-t border-slate-100 pt-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Assigned Role</p>
                <div className="mt-1">
                  <Badge variant="teal">
                    {profile ? ROLE_LABELS[profile.role] : 'Unknown'}
                  </Badge>
                </div>
              </div>
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Account Created</p>
                <p className="mt-1 text-sm text-slate-700">{formatDateTime(profile?.created_at)}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-xs font-medium uppercase text-slate-400">User ID</p>
                <p className="mt-1 font-mono text-xs text-slate-700">{profile?.id ?? '—'}</p>
              </div>
              {profile?.officer ? (
                <div className="sm:col-span-2">
                  <p className="text-xs font-medium uppercase text-slate-400">Staff Designation</p>
                  <p className="mt-1 text-sm font-medium text-navy-900">
                    {profile.officer.designation}
                  </p>
                </div>
              ) : null}
            </div>

            <form onSubmit={handleSaveProfile} className="space-y-4 border-t border-slate-100 pt-4">
              <div className="space-y-1.5">
                <Label htmlFor="profile-fullname">Full Name</Label>
                <Input
                  id="profile-fullname"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="profile-phone">Phone Number</Label>
                <Input
                  id="profile-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+1 555 0100"
                />
              </div>
              {profile?.officer ? (
                <div className="space-y-1.5">
                  <Label htmlFor="profile-availability">Field Availability Status</Label>
                  <select
                    id="profile-availability"
                    value={availability}
                    onChange={(e) => setAvailability(e.target.value as OfficerAvailability)}
                    className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm capitalize text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                  >
                    {AVAILABILITY_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt.replace('_', ' ')}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <Button type="submit" variant="primary" disabled={isSavingProfile}>
                <Save className="h-4 w-4" />
                {isSavingProfile ? 'Saving...' : 'Save Profile Changes'}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="h-fit">
          <CardHeader>
            <div className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-teal-600" />
              <CardTitle>Change Password</CardTitle>
            </div>
            <CardDescription>
              Update your Supabase Auth password for this account.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleUpdatePassword} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="profile-new-password">New Password</Label>
                <Input
                  id="profile-new-password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Minimum 6 characters"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="profile-confirm-password">Confirm New Password</Label>
                <Input
                  id="profile-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Re-enter new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                />
              </div>
              <Button type="submit" variant="accent" disabled={isUpdatingPassword}>
                {isUpdatingPassword ? 'Updating...' : 'Update Password'}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
