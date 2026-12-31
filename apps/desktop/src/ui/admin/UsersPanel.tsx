/**
 * Phase V — Users admin panel.
 *
 * Lists users, lets admins create / disable / re-enable / change role /
 * reset password. Backed by `auth.users.*` (Phase P).
 */
import { formatDate } from '@/i18n/format';
import { t } from '@/i18n';
import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/components/select';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/components/dialog';
import { toast } from '@/ui/hooks/use-toast';
import {
  type AdminUser,
  type OrgRole,
  createUser,
  listUsers,
  resetUserPassword,
  setUserDisabled,
  updateUser,
} from '@/core/admin';
import { MIN_PASSWORD_LENGTH } from '@/core/auth';
import { useSyncStore } from '@/store/syncStore';

export function UsersPanel(): React.ReactElement {
  const callerUserId = useSyncStore((s) => s.userId);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Create dialog state
  const [createOpen, setCreateOpen] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<OrgRole>('member');
  const [newDefaultPw, setNewDefaultPw] = useState('');
  const [creating, setCreating] = useState(false);

  // Reset-password dialog state
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetPw, setResetPw] = useState('');
  const [resetting, setResetting] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await listUsers();
      setUsers(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const handleCreate = async (): Promise<void> => {
    if (!newEmail.trim() || !newDisplayName.trim() || newDefaultPw.length < MIN_PASSWORD_LENGTH) {
      toast({ title: t('Missing fields'), description: t('Email, name, and a password of at least {{MIN_PASSWORD_LENGTH}} characters are required.', { MIN_PASSWORD_LENGTH }), variant: 'destructive' });
      return;
    }
    setCreating(true);
    try {
      await createUser({
        email: newEmail.trim(),
        display_name: newDisplayName.trim(),
        org_role: newRole,
        default_password: newDefaultPw,
      });
      toast({ title: t('User created'), description: t('{{email}} must change password on first login.', { email: newEmail }) });
      setCreateOpen(false);
      setNewEmail('');
      setNewDisplayName('');
      setNewRole('member');
      setNewDefaultPw('');
      void refresh();
    } catch (e) {
      toast({ title: t('Create failed'), description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    } finally {
      setCreating(false);
    }
  };

  const handleRoleChange = async (user: AdminUser, role: OrgRole): Promise<void> => {
    if (user.org_role === role) return;
    try {
      await updateUser({ id: user.id, org_role: role });
      toast({ title: t('Role updated'), description: `${user.email} → ${role}` });
      void refresh();
    } catch (e) {
      toast({ title: t('Update failed'), description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    }
  };

  const handleToggleDisabled = async (user: AdminUser): Promise<void> => {
    const disable = !user.disabled_at;
    try {
      await setUserDisabled(user.id, disable);
      toast({ title: disable ? t('User disabled') : t('User re-enabled'), description: user.email });
      void refresh();
    } catch (e) {
      toast({ title: t('Action failed'), description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    }
  };

  const handleResetSubmit = async (): Promise<void> => {
    if (!resetTarget) return;
    if (resetPw.length < MIN_PASSWORD_LENGTH) {
      toast({ title: t('Password too short'), description: t('Minimum {{MIN_PASSWORD_LENGTH}} characters.', { MIN_PASSWORD_LENGTH }), variant: 'destructive' });
      return;
    }
    setResetting(true);
    try {
      await resetUserPassword(resetTarget.id, resetPw);
      toast({ title: t('Password reset'), description: t('{{email}} must change password on next login.', { email: resetTarget.email }) });
      setResetTarget(null);
      setResetPw('');
    } catch (e) {
      toast({ title: t('Reset failed'), description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    } finally {
      setResetting(false);
    }
  };

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold">{t('Users')}</h3>
          <p className="text-sm text-muted-foreground">{t('Manage organization members and their roles.')}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
            {loading ? t('Loading…') : t('Refresh')}
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)}>{t('New user')}</Button>
        </div>
      </div>

      {error ? (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      <div className="overflow-hidden rounded-md border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="p-2">{t('User')}</th>
              <th className="p-2">{t('Role')}</th>
              <th className="p-2">{t('Status')}</th>
              <th className="p-2">{t('Created')}</th>
              <th className="p-2 text-right">{t('Actions')}</th>
            </tr>
          </thead>
          <tbody>
            {users.length === 0 && !loading ? (
              <tr><td colSpan={5} className="p-4 text-center text-muted-foreground">{t('No users.')}</td></tr>
            ) : null}
            {users.map((u) => {
              const isSelf = u.id === callerUserId;
              const disabled = !!u.disabled_at;
              return (
                <tr key={u.id} className="border-t border-border">
                  <td className="p-2">
                    <div className="font-medium">{u.display_name}</div>
                    <div className="text-xs text-muted-foreground">{u.email}</div>
                    {u.must_change_password ? (
                      <div className="mt-0.5 text-xs uppercase tracking-wide text-amber-700 dark:text-amber-400">{t('Must change pw')}</div>
                    ) : null}
                  </td>
                  <td className="p-2">
                    <Select
                      value={u.org_role}
                      onValueChange={(v) => void handleRoleChange(u, v as OrgRole)}
                      disabled={isSelf || disabled}
                    >
                      <SelectTrigger className="h-8 w-[110px]"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="admin">{t('admin')}</SelectItem>
                        <SelectItem value="member">{t('member')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="p-2">
                    {disabled ? (
                      <span className="rounded bg-muted px-2 py-0.5 text-xs">{t('Disabled')}</span>
                    ) : (
                      <span className="rounded bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-400">{t('Active')}</span>
                    )}
                  </td>
                  <td className="p-2 text-xs text-muted-foreground">{(u.created_at ? formatDate(u.created_at) : '—')}</td>
                  <td className="p-2">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => { setResetTarget(u); setResetPw(''); }}
                        disabled={isSelf}
                      >
                        {t('Reset pw')}
                      </Button>
                      <Button
                        variant={disabled ? 'outline' : 'ghost'}
                        size="sm"
                        onClick={() => void handleToggleDisabled(u)}
                        disabled={isSelf}
                      >
                        {disabled ? t('Re-enable') : t('Disable')}
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Create user dialog */}
      <Dialog open={createOpen} onOpenChange={(o) => { if (!o) setCreateOpen(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('New user')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input placeholder={t('Email')} type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
            <Input placeholder={t('Display name')} value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} />
            <Select value={newRole} onValueChange={(v) => setNewRole(v as OrgRole)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="member">{t('member')}</SelectItem>
                <SelectItem value="admin">{t('admin')}</SelectItem>
              </SelectContent>
            </Select>
            <Input
              placeholder={t('Default password (8+ chars)')}
              type="text"
              value={newDefaultPw}
              onChange={(e) => setNewDefaultPw(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t('The user will be required to change this password on first login.')}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>{t('Cancel')}</Button>
            <Button onClick={() => void handleCreate()} disabled={creating}>
              {creating ? t('Creating…') : t('Create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset password dialog */}
      <Dialog open={!!resetTarget} onOpenChange={(o) => { if (!o) setResetTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Reset password')}</DialogTitle>
          </DialogHeader>
          {resetTarget ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                {t('Set a new default password for')}{' '}<strong>{resetTarget.email}</strong>{t('. They will be required to change it on next login.')}
              </p>
              <Input
                placeholder={t('New default password (8+ chars)')}
                type="text"
                value={resetPw}
                onChange={(e) => setResetPw(e.target.value)}
                autoFocus
              />
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetTarget(null)} disabled={resetting}>{t('Cancel')}</Button>
            <Button onClick={() => void handleResetSubmit()} disabled={resetting}>
              {resetting ? t('Saving…') : t('Reset')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
