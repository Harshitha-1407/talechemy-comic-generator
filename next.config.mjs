/** @type {import('next').NextConfig} */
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
        destination: 'http://127.0.0.1:5000/api/:path*',
      },
      {
        source: '/uploads/:path*',
        destination: 'http://127.0.0.1:5000/api/uploads/:path*',
      },
      {
        source: '/assets/:path*',
        destination: 'http://127.0.0.1:5000/assets/:path*',
      },
    ]
  },
}

export default nextConfig
