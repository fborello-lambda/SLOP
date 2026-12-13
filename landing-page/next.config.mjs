/** @type {import('next').NextConfig} */
const config = {
  // The page has no server part. `next build` writes plain files to out/.
  output: 'export',
  reactStrictMode: true,
  devIndicators: false,
  // The root AGENTS.md is the only agent guide, so `next dev` must not write one here.
  agentRules: false,
  experimental: {
    // Versions are pinned (see the root AGENTS.md), so skip upgrade reminders.
    agentUpgrade: false,
  },
};

export default config;
