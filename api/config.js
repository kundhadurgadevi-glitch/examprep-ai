// Returns the PUBLIC Supabase settings (URL + anon/publishable key). Never put the service_role key here.
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ url: process.env.SUPABASE_URL || '', key: process.env.SUPABASE_ANON_KEY || '' });
}
