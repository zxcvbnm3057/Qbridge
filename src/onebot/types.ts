export interface OneBotActionResponse<T = unknown> {
  status: string;
  retcode: number;
  data: T;
  echo?: string | number;
  wording?: string;
}

export interface OneBotEvent {
  post_type?: string;
  message_type?: string;
  notice_type?: string;
  meta_event_type?: string;
  sub_type?: string;
  time?: number;
  self_id?: number | string;
  message_id?: number | string;
  group_id?: number | string;
  user_id?: number | string;
  raw_message?: string;
  message?: unknown;
  sender?: {
    user_id?: number | string;
    nickname?: string;
    card?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}
