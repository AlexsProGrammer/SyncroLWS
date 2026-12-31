/** A click on a message (e.g. “Undo”) must not close the dialog underneath. */
export function keepToastClicks(event: { target: EventTarget | null; preventDefault(): void }): void {
  if ((event.target as Element | null)?.closest?.('[data-toaster]')) event.preventDefault();
}
