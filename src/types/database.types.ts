export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      app_config: {
        Row: {
          active_day_start: string
          caption_max_chars: number
          daily_notification_cap: number
          default_photo_limit: number
          id: boolean
          max_circle_members: number
          max_circles_per_user: number
          notifications_enabled: boolean
          pending_upload_ttl_minutes: number
          photo_limit_options: number[]
          reminder_lead_minutes: number
          reminder_window_end: string
          reminder_window_start: string
          reveal_local_time: string
          signed_url_ttl_seconds: number
          stale_notification_hours: number
          timezone_change_cooldown_hours: number
          transfer_request_ttl_days: number
        }
        ComputedFields: never
        Insert: {
          active_day_start?: string
          caption_max_chars?: number
          daily_notification_cap?: number
          default_photo_limit?: number
          id?: boolean
          max_circle_members?: number
          max_circles_per_user?: number
          notifications_enabled?: boolean
          pending_upload_ttl_minutes?: number
          photo_limit_options?: number[]
          reminder_lead_minutes?: number
          reminder_window_end?: string
          reminder_window_start?: string
          reveal_local_time?: string
          signed_url_ttl_seconds?: number
          stale_notification_hours?: number
          timezone_change_cooldown_hours?: number
          transfer_request_ttl_days?: number
        }
        Update: {
          active_day_start?: string
          caption_max_chars?: number
          daily_notification_cap?: number
          default_photo_limit?: number
          id?: boolean
          max_circle_members?: number
          max_circles_per_user?: number
          notifications_enabled?: boolean
          pending_upload_ttl_minutes?: number
          photo_limit_options?: number[]
          reminder_lead_minutes?: number
          reminder_window_end?: string
          reminder_window_start?: string
          reveal_local_time?: string
          signed_url_ttl_seconds?: number
          stale_notification_hours?: number
          timezone_change_cooldown_hours?: number
          transfer_request_ttl_days?: number
        }
        Relationships: []
      }
      capture_reminders: {
        Row: {
          attempts: number
          claimed_at: string | null
          k: number
          notify_claim_id: string | null
          send_at: string
          sent_at: string | null
          skip_reason: string | null
          status: string
          story_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          claimed_at?: string | null
          k: number
          notify_claim_id?: string | null
          send_at: string
          sent_at?: string | null
          skip_reason?: string | null
          status?: string
          story_id: string
          user_id: string
        }
        Update: {
          attempts?: number
          claimed_at?: string | null
          k?: number
          notify_claim_id?: string | null
          send_at?: string
          sent_at?: string | null
          skip_reason?: string | null
          status?: string
          story_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "capture_reminders_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: false
            referencedRelation: "daily_stories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "capture_reminders_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      circle_invites: {
        Row: {
          circle_id: string
          created_at: string
          created_by: string | null
          expires_at: string
          id: string
          max_uses: number
          revoked_at: string | null
          secret_hash: string
          used_count: number
        }
        ComputedFields: never
        Insert: {
          circle_id: string
          created_at?: string
          created_by?: string | null
          expires_at: string
          id?: string
          max_uses: number
          revoked_at?: string | null
          secret_hash: string
          used_count?: number
        }
        Update: {
          circle_id?: string
          created_at?: string
          created_by?: string | null
          expires_at?: string
          id?: string
          max_uses?: number
          revoked_at?: string | null
          secret_hash?: string
          used_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "circle_invites_circle_id_fkey"
            columns: ["circle_id"]
            isOneToOne: false
            referencedRelation: "circles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "circle_invites_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      circle_memberships: {
        Row: {
          circle_id: string
          first_eligible_date: string
          id: number
          joined_at: string
          left_at: string | null
          left_reason: string | null
          role: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          circle_id: string
          first_eligible_date: string
          id?: never
          joined_at?: string
          left_at?: string | null
          left_reason?: string | null
          role: string
          user_id: string
        }
        Update: {
          circle_id?: string
          first_eligible_date?: string
          id?: never
          joined_at?: string
          left_at?: string | null
          left_reason?: string | null
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "circle_memberships_circle_id_fkey"
            columns: ["circle_id"]
            isOneToOne: false
            referencedRelation: "circles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "circle_memberships_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      circle_photo_limits: {
        Row: {
          circle_id: string
          created_at: string
          effective_from_date: string
          photo_limit: number
          set_by: string | null
        }
        ComputedFields: never
        Insert: {
          circle_id: string
          created_at?: string
          effective_from_date: string
          photo_limit: number
          set_by?: string | null
        }
        Update: {
          circle_id?: string
          created_at?: string
          effective_from_date?: string
          photo_limit?: number
          set_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "circle_photo_limits_circle_id_fkey"
            columns: ["circle_id"]
            isOneToOne: false
            referencedRelation: "circles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "circle_photo_limits_set_by_fkey"
            columns: ["set_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      circles: {
        Row: {
          created_at: string
          current_photo_limit: number
          deleted_at: string | null
          frozen_through_date: string | null
          id: string
          name: string
          owner_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          current_photo_limit: number
          deleted_at?: string | null
          frozen_through_date?: string | null
          id?: string
          name: string
          owner_id: string
        }
        Update: {
          created_at?: string
          current_photo_limit?: number
          deleted_at?: string | null
          frozen_through_date?: string | null
          id?: string
          name?: string
          owner_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "circles_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      cleanup_nonces: {
        Row: {
          expires_at: string
          issued_at: string
          nonce_hash: string
        }
        ComputedFields: never
        Insert: {
          expires_at: string
          issued_at: string
          nonce_hash: string
        }
        Update: {
          expires_at?: string
          issued_at?: string
          nonce_hash?: string
        }
        Relationships: []
      }
      daily_contributions: {
        Row: {
          circle_id: string
          local_date: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          circle_id: string
          local_date: string
          user_id: string
        }
        Update: {
          circle_id?: string
          local_date?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "daily_contributions_circle_id_fkey"
            columns: ["circle_id"]
            isOneToOne: false
            referencedRelation: "circles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_contributions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_posts: {
        Row: {
          caption: string | null
          captured_at: string | null
          captured_at_source: string | null
          circle_id: string
          committed_at: string | null
          created_at: string
          deleted_at: string | null
          display_path: string
          expires_at: string | null
          height: number | null
          id: string
          local_date: string
          replaces_post_id: string | null
          request_id: string
          section: number | null
          slot: number | null
          status: string
          story_id: string
          thumb_path: string
          user_id: string
          width: number | null
        }
        ComputedFields: never
        Insert: {
          caption?: string | null
          captured_at?: string | null
          captured_at_source?: string | null
          circle_id: string
          committed_at?: string | null
          created_at?: string
          deleted_at?: string | null
          display_path: string
          expires_at?: string | null
          height?: number | null
          id?: string
          local_date: string
          replaces_post_id?: string | null
          request_id: string
          section?: number | null
          slot?: number | null
          status: string
          story_id: string
          thumb_path: string
          user_id: string
          width?: number | null
        }
        Update: {
          caption?: string | null
          captured_at?: string | null
          captured_at_source?: string | null
          circle_id?: string
          committed_at?: string | null
          created_at?: string
          deleted_at?: string | null
          display_path?: string
          expires_at?: string | null
          height?: number | null
          id?: string
          local_date?: string
          replaces_post_id?: string | null
          request_id?: string
          section?: number | null
          slot?: number | null
          status?: string
          story_id?: string
          thumb_path?: string
          user_id?: string
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "daily_posts_circle_id_fkey"
            columns: ["circle_id"]
            isOneToOne: false
            referencedRelation: "circles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_posts_replaces_post_id_fkey"
            columns: ["replaces_post_id"]
            isOneToOne: false
            referencedRelation: "daily_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_posts_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: false
            referencedRelation: "daily_stories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_posts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_stories: {
        Row: {
          attempts: number
          circle_id: string
          current_revision: number
          finalize_after: string
          finalized_at: string | null
          freeze_at: string
          id: string
          last_error: string | null
          local_date: string
          locked_until: string | null
          manifest_stale_at: string | null
          photo_limit: number
          status: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          circle_id: string
          current_revision?: number
          finalize_after: string
          finalized_at?: string | null
          freeze_at: string
          id?: string
          last_error?: string | null
          local_date: string
          locked_until?: string | null
          manifest_stale_at?: string | null
          photo_limit: number
          status?: string
        }
        Update: {
          attempts?: number
          circle_id?: string
          current_revision?: number
          finalize_after?: string
          finalized_at?: string | null
          freeze_at?: string
          id?: string
          last_error?: string | null
          local_date?: string
          locked_until?: string | null
          manifest_stale_at?: string | null
          photo_limit?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "daily_stories_circle_id_fkey"
            columns: ["circle_id"]
            isOneToOne: false
            referencedRelation: "circles"
            referencedColumns: ["id"]
          },
        ]
      }
      deletion_jobs: {
        Row: {
          attempts: number
          created_at: string
          finished_at: string | null
          id: string
          kind: string
          last_error_code: string | null
          next_attempt_at: string
          status: string
          subject_id: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          created_at?: string
          finished_at?: string | null
          id?: string
          kind: string
          last_error_code?: string | null
          next_attempt_at?: string
          status?: string
          subject_id: string
        }
        Update: {
          attempts?: number
          created_at?: string
          finished_at?: string | null
          id?: string
          kind?: string
          last_error_code?: string | null
          next_attempt_at?: string
          status?: string
          subject_id?: string
        }
        Relationships: []
      }
      image_access_rate: {
        Row: {
          calls: number
          user_id: string
          window_start: string
        }
        ComputedFields: never
        Insert: {
          calls?: number
          user_id: string
          window_start: string
        }
        Update: {
          calls?: number
          user_id?: string
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "image_access_rate_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      invite_attempts: {
        Row: {
          attempted_at: string
          id: number
          succeeded: boolean
          user_id: string
        }
        ComputedFields: never
        Insert: {
          attempted_at?: string
          id?: never
          succeeded: boolean
          user_id: string
        }
        Update: {
          attempted_at?: string
          id?: never
          succeeded?: boolean
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "invite_attempts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      job_runs: {
        Row: {
          finished_at: string | null
          id: number
          job: string
          note: string | null
          ok: boolean | null
          started_at: string
        }
        ComputedFields: never
        Insert: {
          finished_at?: string | null
          id?: never
          job: string
          note?: string | null
          ok?: boolean | null
          started_at: string
        }
        Update: {
          finished_at?: string | null
          id?: never
          job?: string
          note?: string | null
          ok?: boolean | null
          started_at?: string
        }
        Relationships: []
      }
      member_blocks: {
        Row: {
          blocked_id: string
          blocker_id: string
          created_at: string
        }
        ComputedFields: never
        Insert: {
          blocked_id: string
          blocker_id: string
          created_at?: string
        }
        Update: {
          blocked_id?: string
          blocker_id?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "member_blocks_blocked_id_fkey"
            columns: ["blocked_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_blocks_blocker_id_fkey"
            columns: ["blocker_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      member_day_windows: {
        Row: {
          active_opens_at: string | null
          closes_at: string
          has_window: boolean
          opens_at: string
          story_id: string
          tz: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active_opens_at?: string | null
          closes_at: string
          has_window: boolean
          opens_at: string
          story_id: string
          tz: string
          user_id: string
        }
        Update: {
          active_opens_at?: string | null
          closes_at?: string
          has_window?: boolean
          opens_at?: string
          story_id?: string
          tz?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "member_day_windows_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: false
            referencedRelation: "daily_stories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_day_windows_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_claims: {
        Row: {
          claim_id: string
          created_at: string
          dispatched_at: string | null
          kind: string
          local_date: string
          state: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          claim_id: string
          created_at?: string
          dispatched_at?: string | null
          kind: string
          local_date: string
          state?: string
          user_id: string
        }
        Update: {
          claim_id?: string
          created_at?: string
          dispatched_at?: string | null
          kind?: string
          local_date?: string
          state?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_claims_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_daily_counts: {
        Row: {
          local_date: string
          n: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          local_date: string
          n?: number
          user_id: string
        }
        Update: {
          local_date?: string
          n?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_daily_counts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_prefs: {
        Row: {
          capture_reminders_enabled: boolean
          comment_notifications_enabled: boolean
          highlight_ready_enabled: boolean
          reply_notifications_enabled: boolean
          social_asked_at: string | null
          push_opt_in_at: string | null
          quiet_hours_end: string | null
          quiet_hours_start: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          capture_reminders_enabled?: boolean
          comment_notifications_enabled?: boolean
          highlight_ready_enabled?: boolean
          reply_notifications_enabled?: boolean
          social_asked_at?: string | null
          push_opt_in_at?: string | null
          quiet_hours_end?: string | null
          quiet_hours_start?: string | null
          user_id: string
        }
        Update: {
          capture_reminders_enabled?: boolean
          comment_notifications_enabled?: boolean
          highlight_ready_enabled?: boolean
          reply_notifications_enabled?: boolean
          social_asked_at?: string | null
          push_opt_in_at?: string | null
          quiet_hours_end?: string | null
          quiet_hours_start?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_prefs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_secrets: {
        Row: {
          singleton: boolean
          tag_salt: string
        }
        ComputedFields: never
        Insert: {
          singleton?: boolean
          tag_salt: string
        }
        Update: {
          singleton?: boolean
          tag_salt?: string
        }
        Relationships: []
      }
      notification_state: {
        Row: {
          credential_error_at: string | null
          last_dispatch_at: string | null
          singleton: boolean
        }
        ComputedFields: never
        Insert: {
          credential_error_at?: string | null
          last_dispatch_at?: string | null
          singleton?: boolean
        }
        Update: {
          credential_error_at?: string | null
          last_dispatch_at?: string | null
          singleton?: boolean
        }
        Relationships: []
      }
      notify_nonces: {
        Row: {
          expires_at: string
          issued_at: string
          nonce_hash: string
        }
        ComputedFields: never
        Insert: {
          expires_at: string
          issued_at: string
          nonce_hash: string
        }
        Update: {
          expires_at?: string
          issued_at?: string
          nonce_hash?: string
        }
        Relationships: []
      }
      ownership_transfer_requests: {
        Row: {
          circle_id: string
          created_at: string
          expires_at: string
          from_user_id: string
          id: string
          resolved_at: string | null
          status: string
          to_user_id: string
        }
        ComputedFields: never
        Insert: {
          circle_id: string
          created_at?: string
          expires_at: string
          from_user_id: string
          id?: string
          resolved_at?: string | null
          status?: string
          to_user_id: string
        }
        Update: {
          circle_id?: string
          created_at?: string
          expires_at?: string
          from_user_id?: string
          id?: string
          resolved_at?: string | null
          status?: string
          to_user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ownership_transfer_requests_circle_id_fkey"
            columns: ["circle_id"]
            isOneToOne: false
            referencedRelation: "circles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ownership_transfer_requests_from_user_id_fkey"
            columns: ["from_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ownership_transfer_requests_to_user_id_fkey"
            columns: ["to_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      photo_reports: {
        Row: {
          circle_id: string | null
          created_at: string
          id: string
          note: string | null
          post_id: string | null
          reason: string
          reported_user_id: string | null
          reporter_id: string
          resolved_at: string | null
        }
        ComputedFields: never
        Insert: {
          circle_id?: string | null
          created_at?: string
          id?: string
          note?: string | null
          post_id?: string | null
          reason: string
          reported_user_id?: string | null
          reporter_id: string
          resolved_at?: string | null
        }
        Update: {
          circle_id?: string | null
          created_at?: string
          id?: string
          note?: string | null
          post_id?: string | null
          reason?: string
          reported_user_id?: string | null
          reporter_id?: string
          resolved_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "photo_reports_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "daily_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photo_reports_reported_user_id_fkey"
            columns: ["reported_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photo_reports_reporter_id_fkey"
            columns: ["reporter_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          age_confirmed_at: string | null
          avatar_path: string | null
          created_at: string
          deletion_requested_at: string | null
          display_name: string
          id: string
          onboarded_at: string | null
          timezone: string
          timezone_changed_at: string | null
        }
        ComputedFields: never
        Insert: {
          age_confirmed_at?: string | null
          avatar_path?: string | null
          created_at?: string
          deletion_requested_at?: string | null
          display_name?: string
          id: string
          onboarded_at?: string | null
          timezone?: string
          timezone_changed_at?: string | null
        }
        Update: {
          age_confirmed_at?: string | null
          avatar_path?: string | null
          created_at?: string
          deletion_requested_at?: string | null
          display_name?: string
          id?: string
          onboarded_at?: string | null
          timezone?: string
          timezone_changed_at?: string | null
        }
        Relationships: []
      }
      push_deliveries: {
        Row: {
          created_at: string
          id: string
          kind: string
          outcome: string | null
          receipt_checked_at: string | null
          receipt_claimed_until: string | null
          ticket_id: string
          token_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          kind: string
          outcome?: string | null
          receipt_checked_at?: string | null
          receipt_claimed_until?: string | null
          ticket_id: string
          token_hash: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          outcome?: string | null
          receipt_checked_at?: string | null
          receipt_claimed_until?: string | null
          ticket_id?: string
          token_hash?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_deliveries_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      push_token_rate: {
        Row: {
          calls: number
          user_id: string
          window_start: string
        }
        ComputedFields: never
        Insert: {
          calls?: number
          user_id: string
          window_start: string
        }
        Update: {
          calls?: number
          user_id?: string
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_token_rate_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      push_tokens: {
        Row: {
          platform: string
          session_id: string | null
          token: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          platform: string
          session_id?: string | null
          token: string
          updated_at?: string
          user_id: string
        }
        Update: {
          platform?: string
          session_id?: string | null
          token?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_tokens_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      storage_cleanup_queue: {
        Row: {
          attempts: number
          bucket: string
          claim_id: string | null
          claimed_until: string | null
          created_at: string
          dead_at: string | null
          id: number
          last_error_class: string | null
          next_attempt_at: string
          path: string
          reason: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          bucket?: string
          claim_id?: string | null
          claimed_until?: string | null
          created_at?: string
          dead_at?: string | null
          id?: never
          last_error_class?: string | null
          next_attempt_at?: string
          path: string
          reason?: string
        }
        Update: {
          attempts?: number
          bucket?: string
          claim_id?: string | null
          claimed_until?: string | null
          created_at?: string
          dead_at?: string | null
          id?: never
          last_error_class?: string | null
          next_attempt_at?: string
          path?: string
          reason?: string
        }
        Relationships: []
      }
      story_manifests: {
        Row: {
          created_at: string
          generator_version: string
          manifest: NonNullable<Json>
          manifest_version: number
          revision: number
          story_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          generator_version: string
          manifest: NonNullable<Json>
          manifest_version: number
          revision: number
          story_id: string
        }
        Update: {
          created_at?: string
          generator_version?: string
          manifest?: NonNullable<Json>
          manifest_version?: number
          revision?: number
          story_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "story_manifests_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: false
            referencedRelation: "daily_stories"
            referencedColumns: ["id"]
          },
        ]
      }
      story_member_reveals: {
        Row: {
          attempts: number
          notified_at: string | null
          notify_claim_id: string | null
          notify_claimed_at: string | null
          notify_skip_reason: string | null
          notify_status: string
          reveal_at: string
          story_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          notified_at?: string | null
          notify_claim_id?: string | null
          notify_claimed_at?: string | null
          notify_skip_reason?: string | null
          notify_status?: string
          reveal_at: string
          story_id: string
          user_id: string
        }
        Update: {
          attempts?: number
          notified_at?: string | null
          notify_claim_id?: string | null
          notify_claimed_at?: string | null
          notify_skip_reason?: string | null
          notify_status?: string
          reveal_at?: string
          story_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "story_member_reveals_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: false
            referencedRelation: "daily_stories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "story_member_reveals_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      timezone_changes: {
        Row: {
          changed_at: string
          id: number
          new_tz: string
          old_tz: string
          reason: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          changed_at?: string
          id?: never
          new_tz: string
          old_tz: string
          reason?: string
          user_id: string
        }
        Update: {
          changed_at?: string
          id?: never
          new_tz?: string
          old_tz?: string
          reason?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "timezone_changes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_ownership_transfer: {
        Args: { p_request: string }
        Returns: string
      }
      api_gate: { Args: never; Returns: undefined }
      app_status: { Args: never; Returns: Json }
      registration_status: { Args: never; Returns: string }
      authorize_image_access: {
        Args: { p_post_ids: string[]; p_variant: string }
        Returns: {
          path: string
          post_id: string
        }[]
      }
      begin_submission: {
        Args: {
          p_capture_source?: string
          p_captured_local?: string
          p_captured_offset_minutes?: number
          p_circle: string
          p_expected_date?: string
          p_expected_section?: number
          p_replaces?: string
          p_request: string
        }
        Returns: {
          display_path: string
          expires_at: string
          local_date: string
          post_id: string
          status: string
          thumb_path: string
        }[]
      }
      block_member: { Args: { p_user: string }; Returns: undefined }
      cancel_ownership_transfer: {
        Args: { p_circle: string }
        Returns: undefined
      }
      cancel_pending_limit: { Args: { p_circle: string }; Returns: number }
      claim_cleanup: {
        Args: { p_nonce: string }
        Returns: {
          claim_id: string
          id: number
          path: string
        }[]
      }
      commit_submission: {
        Args: {
          p_caption?: string
          p_height: number
          p_post: string
          p_width: number
        }
        Returns: string
      }
      complete_cleanup: {
        Args: { p_claim: string; p_ids: number[] }
        Returns: number
      }
      complete_onboarding: {
        Args: {
          p_age_confirmed: boolean
          p_display_name: string
          p_time_zone: string
        }
        Returns: undefined
      }
      create_circle: {
        Args: { p_name: string; p_photo_limit?: number }
        Returns: string
      }
      create_invite: {
        Args: { p_circle: string; p_max_uses?: number; p_ttl_hours?: number }
        Returns: string
      }
      decline_ownership_transfer: {
        Args: { p_request: string }
        Returns: undefined
      }
      delete_circle: {
        Args: { p_circle: string; p_confirm_name: string }
        Returns: undefined
      }
      delete_contribution: { Args: { p_post: string }; Returns: undefined }
      fail_cleanup: {
        Args: { p_claim: string; p_error_class: string; p_id: number }
        Returns: string
      }
      get_circle_members: {
        Args: { p_circle: string }
        Returns: {
          avatar_path: string
          display_name: string
          joined_at: string
          role: string
          user_id: string
        }[]
      }
      get_circle_transfer_request: {
        Args: { p_circle: string }
        Returns: {
          expires_at: string
          from_display_name: string
          from_user_id: string
          i_am_recipient: boolean
          request_id: string
          to_display_name: string
          to_user_id: string
        }[]
      }
      get_cleanup_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          dead: number
          due: number
          leased: number
          oldest_due_seconds: number
        }[]
      }
      get_contributor_profiles: {
        Args: Record<PropertyKey, never>
        Returns: {
          avatar_path: string
          display_name: string
          id: string
        }[]
      }
      get_deletion_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          attempts: number
          cleanup_rows: number
          job_status: string
          requested_at: string
        }[]
      }
      get_highlight_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          circle_id: string
          contributor_ids: string[]
          cover_post_id: string
          local_date: string
          reveal_at: string
          state: string
          story_id: string
        }[]
      }
      get_incoming_transfer_requests: {
        Args: Record<PropertyKey, never>
        Returns: {
          circle_id: string
          circle_name: string
          expires_at: string
          from_display_name: string
          request_id: string
        }[]
      }
      get_notification_tag: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      get_story: { Args: { p_story: string }; Returns: Json }
      get_photo_social: {
        Args: { p_posts: string[] }
        Returns: { comment_count: number; mine: string | null; post_id: string; reactions: Json }[]
      }
      set_photo_reaction: { Args: { p_post: string; p_reaction?: string }; Returns: undefined }
      list_photo_reactions: {
        Args: { p_post: string }
        Returns: { display_name: string; reacted_at: string; reaction: string; user_id: string }[]
      }
      list_photo_comments: {
        Args: { p_before?: string; p_limit?: number; p_post: string }
        Returns: { body: string; created_at: string; display_name: string; id: string; mine: boolean; user_id: string }[]
      }
      add_photo_comment: { Args: { p_body: string; p_post: string }; Returns: Json }
      add_photo_reply: { Args: { p_body: string; p_reply_to: string }; Returns: Json }
      list_photo_threads: {
        Args: { p_before?: string; p_limit?: number; p_post: string }
        Returns: { body: string; created_at: string; display_name: string | null; id: string; mine: boolean; reply_count: number; unavailable: boolean; user_id: string | null }[]
      }
      list_comment_replies: {
        Args: { p_after?: string; p_limit?: number; p_root: string }
        Returns: { body: string; created_at: string; display_name: string; id: string; mine: boolean; reply_to_name: string | null; user_id: string }[]
      }
      locate_comment: { Args: { p_comment: string }; Returns: Json }
      social_notifications_available: { Args: Record<PropertyKey, never>; Returns: boolean }
      set_social_notification_prefs: { Args: { p_comments?: boolean; p_replies?: boolean }; Returns: undefined }
      delete_photo_comment: { Args: { p_comment: string }; Returns: undefined }
      report_comment: { Args: { p_comment: string; p_note?: string; p_reason: string }; Returns: undefined }
      get_circle_streak: {
        Args: { p_circle: string }
        Returns: { current_streak: number; last_complete_date: string | null; longest_streak: number; today_complete: boolean }[]
      }
      get_mystery_photos: { Args: { p_circle?: string }; Returns: Json }
      get_avatars: { Args: { p_users: string[] }; Returns: { user_id: string; avatar_path: string | null }[] }
      authorize_avatar_access: { Args: { p_users: string[] }; Returns: { user_id: string; path: string }[] }
      begin_avatar_upload: { Args: Record<PropertyKey, never>; Returns: string }
      set_avatar: { Args: { p_kind: string; p_value?: string }; Returns: string }
      set_display_name: { Args: { p_name: string }; Returns: string }
      get_circle_participation: { Args: { p_circle: string; p_date: string }; Returns: Json }
      get_circle_milestones: { Args: Record<PropertyKey, never>; Returns: { circle_id: string; circle_name: string; created_on: string; photo_total: number }[] }
      mark_story_opened: { Args: { p_story: string }; Returns: undefined }
      get_opened_stories: { Args: { p_stories: string[] }; Returns: string[] }
      skip_mystery: { Args: { p_circle: string; p_story: string }; Returns: undefined }
      answer_mystery: { Args: { p_choice: string; p_circle: string; p_story: string }; Returns: Json }
      list_week_rewinds: {
        Args: { p_circle?: string; p_limit?: number }
        Returns: { circle_id: string; circle_name: string; cover_post_id: string | null; moment_count: number; photo_total: number; rewind_id: string; week_start: string }[]
      }
      get_submission_options: {
        Args: Record<PropertyKey, never>
        Returns: {
          circle_id: string
          closes_at: string
          current_section: number
          has_window: boolean
          local_date: string
          next_section_starts_at: string
          opens_at: string
          photo_limit: number
          remaining: number
          section_available: boolean
          section_count: number
          section_ends_at: string
          section_starts_at: string
          server_now: string
          used: number
        }[]
      }
      get_submission_state: {
        Args: { p_request: string }
        Returns: {
          captured_at_source: string
          expires_at: string
          local_date: string
          post_id: string
          section: number
          section_ends_at: string
          status: string
        }[]
      }
      get_today_sections: {
        Args: Record<PropertyKey, never>
        Returns: {
          circle_id: string
          ends_at: string
          local_date: string
          post_id: string
          post_status: string
          section: number
          section_count: number
          server_now: string
          starts_at: string
          state: string
        }[]
      }
      get_schedule_notice: {
        Args: Record<PropertyKey, never>
        Returns: {
          circle_id: string
          local_date: string
          next_starts_at: string
          profile_tz: string
          server_now: string
          window_closes_at: string
          window_tz: string
        }[]
      }
      get_waiting_circles: {
        Args: Record<PropertyKey, never>
        Returns: {
          circle_id: string
          first_eligible_date: string
          opens_at: string
          server_now: string
        }[]
      }
      leave_circle: { Args: { p_circle: string }; Returns: undefined }
      list_blocked_members: {
        Args: Record<PropertyKey, never>
        Returns: {
          display_name: string
          user_id: string
        }[]
      }
      list_memories: {
        Args: {
          p_before_date?: string
          p_before_story?: string
          p_circle?: string
          p_limit?: number
        }
        Returns: {
          circle_id: string
          circle_name: string
          contributor_count: number
          cover_post_id: string
          is_new: boolean
          local_date: string
          photo_count: number
          reveal_at: string
          story_id: string
          updating: boolean
        }[]
      }
      list_memory_months: {
        Args: { p_circle?: string }
        Returns: {
          month: string
          stories: number
        }[]
      }
      list_my_contributions: {
        Args: {
          p_before_committed?: string
          p_before_date?: string
          p_before_id?: string
          p_limit?: number
        }
        Returns: {
          can_remove: boolean
          can_replace: boolean
          caption: string
          captured_at: string
          circle_id: string
          circle_name: string
          committed_at: string
          height: number
          local_date: string
          post_id: string
          section: number
          slot: number
          width: number
        }[]
      }
      max_story_photos: { Args: Record<PropertyKey, never>; Returns: number }
      notify_claim: {
        Args: { p_nonce: string }
        Returns: {
          claim_id: string
          kind: string
          story_id: string
          user_id: string
        }[]
      }
      notify_complete: {
        Args: { p_claim: string; p_results: Json; p_unconfirmed?: boolean }
        Returns: string
      }
      notify_note_credential_error: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      notify_receipts_due: {
        Args: { p_limit?: number }
        Returns: {
          id: string
          ticket_id: string
        }[]
      }
      notify_recheck: {
        Args: { p_claims: string[] }
        Returns: {
          claim_id: string
          kind: string
          platforms: string[]
          story_id: string
          tag: string
          tokens: string[]
          ttl_seconds: number
          user_id: string
        }[]
      }
      notify_release: { Args: { p_claim: string }; Returns: string }
      notify_settle_receipts: { Args: { p_results: Json }; Returns: number }
      notify_status: { Args: Record<PropertyKey, never>; Returns: Json }
      redeem_invite: {
        Args: { p_code: string }
        Returns: {
          circle_id: string
          status: string
        }[]
      }
      register_push_token: {
        Args: { p_platform: string; p_token: string }
        Returns: undefined
      }
      register_web_push_subscription: {
        Args: { p_auth: string; p_endpoint: string; p_p256dh: string }
        Returns: undefined
      }
      remove_member: {
        Args: { p_circle: string; p_user: string }
        Returns: undefined
      }
      remove_submission: { Args: { p_post: string }; Returns: undefined }
      rename_circle: {
        Args: { p_circle: string; p_name: string }
        Returns: undefined
      }
      report_photo: {
        Args: { p_note?: string; p_post: string; p_reason: string }
        Returns: undefined
      }
      request_account_deletion: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      request_ownership_transfer: {
        Args: { p_circle: string; p_to: string }
        Returns: string
      }
      requeue_dead_cleanup: { Args: { p_ids: number[] }; Returns: number }
      revoke_invite: { Args: { p_invite: string }; Returns: undefined }
      set_notification_toggles: {
        Args: { p_capture: boolean; p_highlight: boolean }
        Returns: undefined
      }
      set_photo_limit: {
        Args: { p_circle: string; p_limit: number }
        Returns: string
      }
      set_push_opt_in: { Args: { p_on: boolean }; Returns: undefined }
      set_quiet_hours: {
        Args: { p_end: string; p_start: string }
        Returns: undefined
      }
      set_timezone: { Args: { p_time_zone: string }; Returns: string }
      unblock_member: { Args: { p_user: string }; Returns: undefined }
      unregister_push_token: { Args: { p_token: string }; Returns: undefined }
      record_web_push_events: { Args: { p_events: Json }; Returns: number }
      unregister_web_push_subscription: {
        Args: { p_endpoint: string }
        Returns: undefined
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
