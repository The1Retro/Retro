import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://pydpmxusgdufczvztluz.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_G6sLSQejZ3jDgHJFOzi4dg_lr8YRcaJ";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
