import { AppRoute } from './net/enums';

export { AppRoute };

export function parseRoute(hash: string = window.location.hash): AppRoute {
  const path = hash.replace(/^#\/?/, '').split('?')[0].toLowerCase();
  return path === AppRoute.Game ? AppRoute.Game : AppRoute.Lobby;
}

export function routeHash(route: AppRoute): string {
  return `#/${route}`;
}
