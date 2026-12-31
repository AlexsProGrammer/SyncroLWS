/** The first start, in three steps: name, template, and a server if wanted. */
import * as React from 'react';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import { TEMPLATES, type TemplateId } from '@/core/templates';
import { run } from '@/core/feedback';
import { useProfileStore } from '@/store/profileStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { t } from '@/i18n';
import { useConnectDialog } from './ConnectWizard';
import { TemplatePicker } from './TemplatePicker';

const COLOR = '#6366f1';

export function Onboarding({ onJoin }: { onJoin: () => void }): React.ReactElement {
  const [step, setStep] = React.useState<1 | 2 | 3>(1);
  const [name, setName] = React.useState('');
  const [template, setTemplate] = React.useState<{ id: TemplateId; tools: string[] }>({
    id: 'work',
    tools: TEMPLATES[0]!.tools,
  });
  const [busy, setBusy] = React.useState(false);

  const finish = async (connect: boolean): Promise<void> => {
    setBusy(true);
    await run(
      async () => {
        const profiles = useProfileStore.getState();
        const profile = await profiles.createProfile(name.trim(), COLOR, 'personal');
        await profiles.setActiveProfile(profile.id);
        await useWorkspaceStore.getState().createWorkspace({
          name: TEMPLATES.find((entry) => entry.id === template.id)!.name(),
          color: COLOR,
          tools: template.tools,
        });
        profiles.setGatePassed(true);
        if (connect) useConnectDialog.setState({ open: true });
      },
      { error: t('The setup could not be finished') },
    );
    setBusy(false);
  };

  return (
    <div className="flex w-full max-w-sm flex-col gap-4">
      <p className="text-center text-sm text-muted-foreground">{t('Step {{step}} of 3', { step })}</p>

      {step === 1 && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) setStep(2);
          }}
        >
          <label htmlFor="onboarding-name" className="text-sm font-medium">
            {t('Your name')}
          </label>
          <Input id="onboarding-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          <Button type="submit" disabled={!name.trim()}>
            {t('Next')}
          </Button>
          <Button type="button" variant="link" onClick={onJoin}>
            {t('I already use SyncroLWS on another device')}
          </Button>
        </form>
      )}

      {step === 2 && (
        <>
          <TemplatePicker
            template={template.id}
            tools={template.tools}
            onChange={(id, tools) => setTemplate({ id, tools })}
          />
          <div className="flex justify-between gap-2">
            <Button variant="outline" onClick={() => setStep(1)}>
              {t('Back')}
            </Button>
            <Button onClick={() => setStep(3)}>{t('Next')}</Button>
          </div>
        </>
      )}

      {step === 3 && (
        <>
          <p className="text-sm">
            {t('Connect to a server to have your data on several devices and to share workspaces. You can also do this later.')}
          </p>
          <div className="flex justify-between gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setStep(2)}>
              {t('Back')}
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" disabled={busy} onClick={() => void finish(false)}>
                {t('Skip')}
              </Button>
              <Button disabled={busy} onClick={() => void finish(true)}>
                {t('Connect to a server')}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
