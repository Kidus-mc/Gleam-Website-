// The on/off switch for all of Gleam. true = paused: visitors see a "taking a break" page, bookings and
// logins are closed, and the 5-minute check, hourly charges and "[Gleam alert]" emails are all off.
// To bring Gleam back: restore the Supabase project first, then set this to false and deploy.
export const PAUSED = true;
