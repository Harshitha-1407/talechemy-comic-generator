/** @type {import('next').NextConfig} */
const backendUrl = process.env.TALECHEMY_BACKEND_URL || 'http://127.0.0.1:5000'

const nextConfig = {
  typescript: {
    ignoreBuildErrors: false,
  },
  images: {
    unoptimized: true,
  },
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${backendUrl}/api/:path*`,
      },
      {
        source: '/uploads/:path*',
        destination: `${backendUrl}/api/uploads/:path*`,
      },
      {
        source: '/assets/:path*',
        destination: `${backendUrl}/assets/:path*`,
      },
      // Flask renders the author sign-in and profile pages. Proxy them (and
      // their static assets) so the Next.js UI can use the same session cookie.
      {
        source: '/login',
        destination: `${backendUrl}/login`,
      },
      {
        source: '/register',
        destination: `${backendUrl}/register`,
      },
      {
        source: '/profiles',
        destination: `${backendUrl}/profiles`,
      },
      {
        source: '/demo',
        destination: `${backendUrl}/demo`,
      },
      {
        source: '/logout',
        destination: `${backendUrl}/logout`,
      },
      {
        source: '/profile',
        destination: `${backendUrl}/profile`,
      },
      {
        source: '/avatar',
        destination: `${backendUrl}/avatar`,
      },
      {
        source: '/static/:path*',
        destination: `${backendUrl}/static/:path*`,
      },
    ]
  },
}

export default nextConfig
