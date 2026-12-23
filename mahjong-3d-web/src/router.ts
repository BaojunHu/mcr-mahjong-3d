export type AppRoute = 'lobby' | 'game';

export function parseRoute(hash: string = window.location.hash): AppRoute {
  const path = hash.replace(/^#\/?/, '').split('?')[0].toLowerCase();
  return path === 'game' ? 'game' : 'lobby';
}

export function routeHash(route: AppRoute): string {
  return `#/${route}`;
}
