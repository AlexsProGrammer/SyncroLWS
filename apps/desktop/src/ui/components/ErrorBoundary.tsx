import { t } from '@/i18n';
import * as React from 'react';
import { Button } from './button';

/** Contains a crash to the part of the screen that caused it. */
export class ErrorBoundary extends React.Component<
  { name: string; children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[${this.props.name}] crashed:`, error, info.componentStack);
  }

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
        <p className="text-sm font-medium text-foreground">{t('{{name}} stopped working.', { name: this.props.name })}</p>
        <p className="max-w-md break-all text-center text-xs text-muted-foreground">
          {error.message}
        </p>
        <Button size="sm" variant="outline" onClick={() => this.setState({ error: null })}>
          {t('Try again')}
        </Button>
      </div>
    );
  }
}
