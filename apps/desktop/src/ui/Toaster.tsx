import React from 'react';
import {
  Toast,
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from '@/ui/components/toast';
import { useToast } from '@/ui/hooks/use-toast';
import { t } from '@/i18n';

export function Toaster(): React.ReactElement {
  const { toasts, dismiss } = useToast();

  return (
    <ToastProvider>
      {toasts.map(({ id, title, description, variant, actions, details, ...props }) => (
        <Toast key={id} variant={variant} onOpenChange={(open) => !open && dismiss(id)} {...props}>
          <div className="grid min-w-0 gap-1">
            {title && <ToastTitle>{title}</ToastTitle>}
            {description && <ToastDescription>{description}</ToastDescription>}
            {details && (
              <details className="text-xs">
                <summary>{t('Details')}</summary>
                <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words">{details}</pre>
              </details>
            )}
          </div>
          {actions?.map((action) => (
            <ToastAction
              key={action.label}
              altText={action.label}
              onClick={() => {
                action.onClick();
                dismiss(id);
              }}
            >
              {action.label}
            </ToastAction>
          ))}
          <ToastClose />
        </Toast>
      ))}
      <ToastViewport />
    </ToastProvider>
  );
}
