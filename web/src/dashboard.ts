import { z } from 'zod';
import { createPlatformApi, PlatformApiError } from '../../server/public/platform-api.js';
import {
  authPath,
  dashboard,
  destinationFor,
  pagesFor,
  roleLabel,
  sessionUser,
} from '../../server/public/platform-session.js';

const count = z.int().nonnegative();
const timestamp = z.iso.datetime();
const summary = z.object({
  branchId: z.string(),
  branchName: z.string(),
  asOf: timestamp,
  today: z
    .object({ orders: count, salesTotalMinor: z.string().regex(/^\d+$/), salesCount: count })
    .optional(),
  orders: z.object({ submitted: count, underReview: count }).optional(),
  recentOrders: z
    .array(
      z.object({
        orderNumber: z.string(),
        name: z.string().nullable(),
        status: z.string(),
        submittedAt: timestamp,
        totalMinor: count,
      }),
    )
    .optional(),
  inventory: z
    .object({
      lowStock: count,
      nearExpiry: count,
      alerts: z.array(
        z.object({
          name: z.string(),
          kind: z.enum(['lowStock', 'nearExpiry']),
          unit: z.string(),
          quantity: z.string(),
          expiryDate: z.string().nullable(),
        }),
      ),
    })
    .optional(),
  activeCustomers: count.optional(),
  pendingPrescriptions: count.optional(),
  openTickets: count.optional(),
});

export type Summary = z.infer<typeof summary>;
export type Page = { path: string; label: string; icon: string };
export type Workspace = { name: string; role: string; pages: Page[]; data: Summary };
const api = createPlatformApi();
const login = () => location.replace(authPath('/login.html', '/app/dashboard'));

export async function loadWorkspace(): Promise<Workspace | void> {
  const user = await sessionUser(api);
  if (!user) return login();
  const pages: Page[] = pagesFor(user).filter((page) => page !== undefined);
  if (!pages.includes(dashboard)) return location.replace(destinationFor(user));
  try {
    const data = summary.parse(await api.request('/dashboard'));
    return { data, pages, name: user.display_name, role: roleLabel(user) };
  } catch (error) {
    if (error instanceof PlatformApiError && error.status === 401) return login();
    throw error;
  }
}

// The existing dashboard uses two minor digits. Keep the integer as text.
export function money(minor: number | string) {
  const digits = String(minor).padStart(3, '0');
  return BigInt(digits.slice(0, -2)).toLocaleString('en-US') + '.' + digits.slice(-2);
}
