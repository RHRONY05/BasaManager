import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import {
  caretakerDashboardDtoSchema,
  landlordDashboardDtoSchema,
  tenantDashboardDtoSchema,
  type CaretakerDashboardDto,
  type LandlordDashboardDto,
  type TenantDashboardDto,
} from '@bm/shared';
import { apiFetch } from './client';
import { keys } from './keys';

export function landlordDashboardQueryOptions(month?: string) {
  const qs = month ? `?month=${encodeURIComponent(month)}` : '';
  return queryOptions<LandlordDashboardDto>({
    queryKey: keys.landlordDashboard(month),
    queryFn: ({ signal }) =>
      apiFetch<LandlordDashboardDto>(`/api/dashboard/landlord${qs}`, {
        schema: landlordDashboardDtoSchema,
        signal,
      }),
    placeholderData: keepPreviousData,
  });
}

export function useLandlordDashboard(month?: string, options?: { enabled?: boolean }) {
  return useQuery({
    ...landlordDashboardQueryOptions(month),
    enabled: options?.enabled ?? true,
  });
}

export function caretakerDashboardQueryOptions() {
  return queryOptions<CaretakerDashboardDto>({
    queryKey: keys.caretakerDashboard(),
    queryFn: ({ signal }) =>
      apiFetch<CaretakerDashboardDto>('/api/dashboard/caretaker', {
        schema: caretakerDashboardDtoSchema,
        signal,
      }),
  });
}

export function useCaretakerDashboard(options?: { enabled?: boolean }) {
  return useQuery({
    ...caretakerDashboardQueryOptions(),
    enabled: options?.enabled ?? true,
  });
}

export function tenantDashboardQueryOptions() {
  return queryOptions<TenantDashboardDto>({
    queryKey: keys.tenantDashboard(),
    queryFn: ({ signal }) =>
      apiFetch<TenantDashboardDto>('/api/dashboard/tenant', {
        schema: tenantDashboardDtoSchema,
        signal,
      }),
  });
}

export function useTenantDashboard(options?: { enabled?: boolean }) {
  return useQuery({
    ...tenantDashboardQueryOptions(),
    enabled: options?.enabled ?? true,
  });
}
