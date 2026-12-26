import { createPlatformApi } from './api-client';

/**
 * The single same-origin platform client of the browser bundle.
 *
 * It lives outside `dashboard.ts` so screens that only need to talk to the API
 * — the access screen above all — do not pull the dashboard module (zod summary
 * schemas, workspace loader, summary cache) into their chunk.
 */
export const api = createPlatformApi();
