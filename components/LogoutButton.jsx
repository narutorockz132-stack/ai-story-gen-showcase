import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { signOut } from '../utils/supabaseClient';
import { useAuth } from '../pages/_app';

export default function LogoutButton({ compact = false, className = '' }) {
  const { user, setUser } = useAuth();
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleClick = async () => {
    if (loading) return;
    if (!user) {
      router.push('/login');
      return;
    }

    setLoading(true);
    try {
      const { error } = await signOut();
      if (error) {
        console.error('Sign out error:', error);
        alert('Failed to sign out.');
        return;
      }
      setUser(null);
      router.push('/login');
    } catch (err) {
      console.error(err);
      alert('Unexpected error signing out.');
    } finally {
      setLoading(false);
    }
  };

  if (!user) return null;

  if (compact) {
    return (
      <button
        onClick={handleClick}
        disabled={loading}
        aria-label={loading ? 'Signing out' : 'Log out'}
        title={loading ? 'Signing out...' : 'Log out'}
        className={`w-9 h-9 flex items-center justify-center bg-gradient-to-r from-accent to-pink-600 hover:opacity-90 text-white rounded-full shadow-sm disabled:opacity-50 ${className}`}
      >
        {loading ? '⏳' : '⎋'}
      </button>
    );
  }

  return (
    <button
      onClick={handleClick}
      disabled={loading}
      className={`text-sm py-1 px-3 bg-red-600 text-white rounded shadow-md disabled:opacity-50 ${className}`}
    >
      {loading ? 'Signing out...' : 'Log Out'}
    </button>
  );
}
