import { useState } from 'react';
import { useRouter } from 'next/router';
import { signIn } from '../utils/supabaseClient';
import Link from 'next/link';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleLogin = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const { error } = await signIn(email, password);

      if (error) {
        setError(error.message);
        setLoading(false);
      } else {
        router.push('/');
      }
    } catch (err) {
      setError(
        err?.message?.includes('fetch')
          ? 'Could not reach Supabase. The project may be paused or unavailable.'
          : err?.message || 'Login failed. Please try again.'
      );
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex justify-center sm:items-center py-10 sm:py-0 bg-gray-900 relative overflow-hidden px-4">
      {/* Dreamy Background Gradient Blobs */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-0 -left-4 w-72 h-72 bg-accent rounded-full mix-blend-multiply filter blur-xl opacity-20 animate-blob"></div>
        <div className="absolute top-0 -right-4 w-72 h-72 bg-pink-500 rounded-full mix-blend-multiply filter blur-xl opacity-20 animate-blob animation-delay-2000"></div>
        <div className="absolute -bottom-8 left-20 w-72 h-72 bg-accent rounded-full mix-blend-multiply filter blur-xl opacity-20 animate-blob animation-delay-4000"></div>
      </div>

      {/* Login Card */}
      <div className="relative z-10 bg-gray-800 border border-gray-700 rounded-2xl shadow-2xl w-full max-w-md p-6 sm:p-8">
        {/* Logo */}
        <div className="text-center mb-8">
          <button
            type="button"
            onClick={() => router.push('/')}
            className="inline-flex items-center justify-center hover:opacity-90 transition"
            aria-label="Home"
          >
            <img src="/logo/storygenlogo.png" alt="DreamPress" className="h-24 w-auto" />
          </button>
          <p className="text-gray-400 text-sm">Welcome back, storyteller ✨</p>
        </div>
        <form onSubmit={handleLogin} className="space-y-5">
          <div>
            <label className="block text-gray-300 font-medium mb-2">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-4 py-2.5 sm:py-3 bg-gray-900 text-white rounded-lg border border-gray-700 focus:border-accent focus:outline-none transition"
              placeholder="you@example.com"
              required
            />
          </div>

          <div>
            <label className="block text-gray-300 font-medium mb-2">Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-4 py-2.5 sm:py-3 bg-gray-900 text-white rounded-lg border border-gray-700 focus:border-accent focus:outline-none transition"
              placeholder="••••••••"
              required
            />
          </div>

          {error && (
            <div className="bg-red-500/20 border border-red-500 text-red-200 px-4 py-3 rounded-lg text-sm">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-gradient-to-r from-accent to-pink-600 hover:opacity-90 text-white py-3 rounded-lg font-semibold disabled:opacity-50 transition shadow-lg"
          >
            {loading ? (
              <span className="flex items-center justify-center gap-2">
                <span className="animate-spin">⏳</span>
                Logging in...
              </span>
            ) : (
              'Login'
            )}
          </button>
        </form>

        <div className="mt-6 text-center">
          <p className="text-gray-400 text-sm">
            Don't have an account?{' '}
            <Link href="/signup" className="text-accent hover:text-accent/90 font-medium transition">
              Sign up
            </Link>
          </p>
        </div>

        {/* Decorative Elements */}
        <div className="absolute -top-10 -right-10 w-20 h-20 bg-gradient-to-br from-accent to-pink-500 rounded-full blur-2xl opacity-30"></div>
        <div className="absolute -bottom-10 -left-10 w-20 h-20 bg-gradient-to-tr from-accent to-pink-500 rounded-full blur-2xl opacity-30"></div>
      </div>

      {/* Add animations to globals.css or tailwind.config.js */}
      <style jsx>{`
        @keyframes blob {
          0% {
            transform: translate(0px, 0px) scale(1);
          }
          33% {
            transform: translate(30px, -50px) scale(1.1);
          }
          66% {
            transform: translate(-20px, 20px) scale(0.9);
          }
          100% {
            transform: translate(0px, 0px) scale(1);
          }
        }
        .animate-blob {
          animation: blob 7s infinite;
        }
        .animation-delay-2000 {
          animation-delay: 2s;
        }
        .animation-delay-4000 {
          animation-delay: 4s;
        }
      `}</style>
    </div>
  );
}
