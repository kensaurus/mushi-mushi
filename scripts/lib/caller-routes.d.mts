export interface ApiRoute {
  method: string
  path: string
  file: string
  auth: string
  /** Scopes of which a key needs one; [] = any valid key; null = no key is accepted. */
  keyScopes: string[] | null
}
export interface ApiCall {
  /** null = the caller's source does not say which. */
  method: string | null
  path: string
  scopes: readonly string[]
}
export function apiRoutes(): ApiRoute[]
export function routesFor(method: string | null, path: string, routes?: ApiRoute[]): ApiRoute[]
export function refusalOf(call: ApiCall, routes?: ApiRoute[]): string | null
