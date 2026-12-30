import { lazy, Suspense, type ReactNode } from 'react';
import { TableSkeleton } from '@/components/QueryState';

/** The panel's areas, each loaded on its first visit, so the sign-in page stays small. */

export const TotpPage = lazy(() => import('@/pages/login/TotpPage').then((m) => ({ default: m.TotpPage })));
export const EnrollPage = lazy(() => import('@/pages/login/EnrollPage').then((m) => ({ default: m.EnrollPage })));
export const PlansPage = lazy(() => import('@/pages/plans/PlansPage').then((m) => ({ default: m.PlansPage })));
export const PlanPage = lazy(() => import('@/pages/plans/PlanPage').then((m) => ({ default: m.PlanPage })));
export const NewPlanPage = lazy(() => import('@/pages/plans/NewPlanPage').then((m) => ({ default: m.NewPlanPage })));
export const ProductsPage = lazy(() => import('@/pages/products/ProductsPage').then((m) => ({ default: m.ProductsPage })));
export const AdminsPage = lazy(() => import('@/pages/admins/AdminsPage').then((m) => ({ default: m.AdminsPage })));
export const SecurityPage = lazy(() => import('@/pages/account/SecurityPage').then((m) => ({ default: m.SecurityPage })));
export const AppearancePage = lazy(() => import('@/pages/appearance/AppearancePage').then((m) => ({ default: m.AppearancePage })));
export const UsersPage = lazy(() => import('@/pages/users/UsersPage').then((m) => ({ default: m.UsersPage })));
export const UserPage = lazy(() => import('@/pages/users/UserPage').then((m) => ({ default: m.UserPage })));
export const PeoplePage = lazy(() => import('@/pages/moderation/people/PeoplePage').then((m) => ({ default: m.PeoplePage })));
export const ChatsPage = lazy(() => import('@/pages/users/chats/ChatsPage').then((m) => ({ default: m.ChatsPage })));
export const PhotoQueuePage = lazy(() => import('@/pages/moderation/PhotoQueuePage').then((m) => ({ default: m.PhotoQueuePage })));
export const VideoQueuePage = lazy(() => import('@/pages/moderation/VideoQueuePage').then((m) => ({ default: m.VideoQueuePage })));
export const FaceQueuePage = lazy(() => import('@/pages/moderation/FaceQueuePage').then((m) => ({ default: m.FaceQueuePage })));
export const TextQueuePage = lazy(() => import('@/pages/moderation/TextQueuePage').then((m) => ({ default: m.TextQueuePage })));
export const ReportsPage = lazy(() => import('@/pages/moderation/ReportsPage').then((m) => ({ default: m.ReportsPage })));
export const ReportPage = lazy(() => import('@/pages/moderation/ReportPage').then((m) => ({ default: m.ReportPage })));
export const HoldsPage = lazy(() => import('@/pages/moderation/HoldsPage').then((m) => ({ default: m.HoldsPage })));
export const AppealsPage = lazy(() => import('@/pages/moderation/AppealsPage').then((m) => ({ default: m.AppealsPage })));
export const TermsPage = lazy(() => import('@/pages/moderation/TermsPage').then((m) => ({ default: m.TermsPage })));
export const DeviceBansPage = lazy(() => import('@/pages/moderation/DeviceBansPage').then((m) => ({ default: m.DeviceBansPage })));
export const AuditPage = lazy(() => import('@/pages/system/AuditPage').then((m) => ({ default: m.AuditPage })));
export const HostsPage = lazy(() => import('@/pages/HostsPage').then((m) => ({ default: m.HostsPage })));

export function Loading({ children }: { children: ReactNode }) {
  return <Suspense fallback={<TableSkeleton rows={5} />}>{children}</Suspense>;
}
