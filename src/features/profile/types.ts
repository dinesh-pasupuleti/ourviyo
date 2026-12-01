import type { Database } from '@/types/database.types';

export type Profile = Pick<
  Database['public']['Tables']['profiles']['Row'],
  'id' | 'display_name' | 'timezone' | 'onboarded_at' | 'age_confirmed_at' | 'timezone_changed_at' | 'avatar_path' | 'created_at' | 'deletion_requested_at'
>;
