const backend = process.env.BACKEND_URL || 'http://backend:3001';

module.exports = {
  async rewrites() {
    return [
      { source: '/api/v1/:path*', destination: backend + '/api/v1/:path*' },
      { source: '/socket.io/:path*', destination: backend + '/socket.io/:path*' },
    ];
  },
};
