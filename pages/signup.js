import { useState } from 'react';
import { useRouter } from 'next/router';
import { signUp } from '../utils/supabaseClient';
import Link from 'next/link';

export default function Signup() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const router = useRouter();

  const handleSignup = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      setLoading(false);
      return;
    }

    if (password.length < 6) {
      setError('Password must be at least 6 characters');
      setLoading(false);
      return;
    }

    const { data, error } = await signUp(email, password);

    if (error) {
      setError(error.message);
      setLoading(false);
    } else {
      setSuccess(true);
      setTimeout(() => {
        router.push('/');
      }, 2000);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-900 relative overflow-hidden">
      {/* Animated gradient blob background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div 
          className="absolute top-0 left-1/4 w-96 h-96 bg-gradient-to-br from-accent to-pink-500 rounded-full blur-3xl opacity-20 animate-blob"
          style={{ animationDelay: '0s' }}
        />
        <div 
          className="absolute top-1/3 right-1/4 w-96 h-96 bg-gradient-to-br from-pink-500 to-accent rounded-full blur-3xl opacity-20 animate-blob"
          style={{ animationDelay: '2s' }}
        />
        <div 
          className="absolute bottom-0 left-1/2 w-96 h-96 bg-gradient-to-br from-accent to-pink-400 rounded-full blur-3xl opacity-20 animate-blob"
          style={{ animationDelay: '4s' }}
        />
      </div>

      <div className="relative z-10 bg-gray-800/80 backdrop-blur-xl p-8 rounded-2xl shadow-2xl w-full max-w-md border border-gray-700/50">
        {/* Logo Header */}
        <div className="text-center mb-8">
          <button
            type="button"
            onClick={() => router.push('/')}
            className="inline-flex items-center justify-center hover:opacity-90 transition mb-2"
            aria-label="Home"
          >
            <img src="/logo/storygenlogo.png" alt="DreamPress" className="h-24 w-auto" />
          </button>
          <p className="text-gray-400 text-sm">Begin your creative journey ✨</p>
        </div>
        
        {success ? (
          <div className="bg-gradient-to-r from-green-500/20 to-emerald-500/20 border border-green-400/50 text-green-200 px-6 py-4 rounded-xl text-center backdrop-blur-sm">
            <div className="text-2xl mb-2">🎉</div>
            <div className="font-semibold">Account created!</div>
            <div className="text-sm text-green-300 mt-1">Redirecting to your stories...</div>
          </div>
        ) : (
          <form onSubmit={handleSignup} className="space-y-5">
            <div>
              <label className="block text-gray-300 mb-2 text-sm font-medium">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-3 bg-gray-900/50 text-white rounded-xl border border-gray-700 focus:border-accent focus:ring-2 focus:ring-accent/20 focus:outline-none transition backdrop-blur-sm"
                placeholder="your@email.com"
                required
              />
            </div>

            <div>
              <label className="block text-gray-300 mb-2 text-sm font-medium">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-4 py-3 bg-gray-900/50 text-white rounded-xl border border-gray-700 focus:border-accent focus:ring-2 focus:ring-accent/20 focus:outline-none transition backdrop-blur-sm"
                placeholder="At least 6 characters"
                required
              />
            </div>

            <div>
              <label className="block text-gray-300 mb-2 text-sm font-medium">Confirm Password</label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-4 py-3 bg-gray-900/50 text-white rounded-xl border border-gray-700 focus:border-accent focus:ring-2 focus:ring-accent/20 focus:outline-none transition backdrop-blur-sm"
                placeholder="Confirm your password"
                required
              />
            </div>

            {error && (
              <div className="bg-red-500/20 border border-red-400/50 text-red-200 px-4 py-3 rounded-xl backdrop-blur-sm">
                <div className="flex items-center gap-2">
                  <span>⚠️</span>
                  <span className="text-sm">{error}</span>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-gradient-to-r from-accent to-pink-600 hover:opacity-90 text-white py-3 rounded-xl font-semibold disabled:opacity-50 transition shadow-lg shadow-accent/20 hover:shadow-accent/40"
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <span className="animate-spin">⏳</span>
                  Creating your account...
                </span>
              ) : (
                'Create Account'
              )}
            </button>
          </form>
        )}

        <div className="mt-6 text-center">
          <p className="text-gray-400 text-sm">
            Already have an account?{' '}
            <Link href="/login" className="text-accent hover:text-accent/90 font-medium transition">
              Login
            </Link>
          </p>
        </div>

        {/* Decorative elements */}
        <div className="absolute -top-10 -right-10 w-20 h-20 bg-accent/10 rounded-full blur-2xl pointer-events-none" />
        <div className="absolute -bottom-10 -left-10 w-20 h-20 bg-pink-500/10 rounded-full blur-2xl pointer-events-none" />
      </div>

      <style jsx>{`
        @keyframes blob {
          0%, 100% {
            transform: translate(0, 0) scale(1);
          }
          33% {
            transform: translate(30px, -50px) scale(1.1);
          }
          66% {
            transform: translate(-20px, 20px) scale(0.9);
          }
        }
        .animate-blob {
          animation: blob 7s infinite;
        }
      `}</style>
    </div>
  );
}
