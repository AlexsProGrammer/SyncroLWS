/** A message of the system (and in the app). Only works while the app runs. */
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { eventBus } from './events';

export async function systemNotify(title: string, body?: string): Promise<void> {
  try {
    let allowed = await isPermissionGranted();
    if (!allowed) allowed = (await requestPermission()) === 'granted';
    if (allowed) sendNotification({ title, body });
  } catch (err) {
    // Without the permission or outside the desktop app the message in the app stays.
    console.warn('[notify] no system notification:', err);
  }
}

export async function notify(title: string, body?: string): Promise<void> {
  eventBus.emit('notification:show', { title, body: body ?? '', type: 'info' });
  await systemNotify(title, body);
}

/** A short beep, without a sound file. */
export function beep(): void {
  try {
    const context = new AudioContext();
    const gain = context.createGain();
    gain.gain.value = 0.15;
    gain.connect(context.destination);
    for (const at of [0, 0.3, 0.6]) {
      const tone = context.createOscillator();
      tone.frequency.value = 880;
      tone.connect(gain);
      tone.start(context.currentTime + at);
      tone.stop(context.currentTime + at + 0.18);
    }
    setTimeout(() => void context.close(), 1500);
  } catch (err) {
    console.warn('[notify] no sound:', err);
  }
}
