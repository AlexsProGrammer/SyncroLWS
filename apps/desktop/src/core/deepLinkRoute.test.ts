import { describe, expect, it } from 'vitest';
import { routeDeepLink } from './deepLinkRoute';

describe('routeDeepLink', () => {
  it.each([
    ['/entity/task/abc', { kind: 'entry', type: 'task', id: 'abc' }],
    ['/entity/calendar_event/abc', { kind: 'entry', type: 'calendar_event', id: 'abc' }],
    ['/workspace/w1', { kind: 'workspace', id: 'w1' }],
    ['/share/tok', { kind: 'share' }],
    ['/task/abc', null],
    ['', null],
  ])('%s', (path, route) => {
    expect(routeDeepLink(path)).toEqual(route);
  });
});
