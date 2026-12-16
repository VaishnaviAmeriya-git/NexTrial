import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Lock,
  Mail,
  AlertCircle,
  ArrowRight,
  UserPlus,
  CheckCircle,
  User,
} from 'lucide-react';
import apiClient from '../api/client';
import { useAuth } from '../context/AuthContext';

const SHOW_DEMO_SHORTCUTS = import.meta.env.VITE_DEMO_MODE === 'true';
const PASSWORD_POLICY_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).{8,128}$/;

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState('login'); // 'login' | 'register'

  // Login State (blank by default; no prefilled production credentials)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Registration State
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [regError, setRegError] = useState('');
  const [regSuccess, setRegSuccess] = useState('');
  const [regLoading, setRegLoading] = useState(false);

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const loggedUser = await login(email, password);
      if (loggedUser?.role === 'recruiter') {
        navigate('/participants');
      } else {
        navigate('/dashboard');
      }
    } catch (err) {
      const msg = err.response?.data?.error?.message || 'Login failed. Please check your credentials.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterSubmit = async (e) => {
    e.preventDefault();
    setRegError('');
    setRegSuccess('');

    if (regName.trim().length < 2) {
      setRegError('Full name must be at least 2 characters.');
      return;
    }
    if (!PASSWORD_POLICY_REGEX.test(regPassword)) {
      setRegError(
        'Password must be at least 8 characters and include uppercase, lowercase, number, and special character.'
      );
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setRegError('Password and Confirm Password do not match.');
      return;
    }

    setRegLoading(true);
    try {
      const res = await apiClient.post('/auth/register', {
        name: regName.trim(),
        email: regEmail.trim(),
        password: regPassword,
        confirmPassword: regConfirmPassword,
      });
      setRegSuccess(
        res.data?.message ||
          'Registration submitted. Your account is pending administrator approval before you can sign in.'
      );
      setRegName('');
      setRegEmail('');
      setRegPassword('');
      setRegConfirmPassword('');
    } catch (err) {
      const msg =
        err.response?.data?.error?.message ||
        'Registration could not be completed. Please verify your entries.';
      setRegError(msg);
    } finally {
      setRegLoading(false);
    }
  };

  const fillCredentials = (roleEmail, rolePass) => {
    setMode('login');
    setEmail(roleEmail);
    setPassword(rolePass);
    setError('');
  };

  return (
    <div className="min-h-screen flex flex-col bg-surface-page text-text-main">
      {/* 1. Thin Saffron Strip */}
      <div className="h-1 bg-saffron w-full" role="presentation" />

      {/* 2. Persistent Notice Bar */}
      <div className="bg-amber-100 border-b border-amber-300 px-4 py-1.5 text-xs text-amber-900 font-medium text-center">
        Prototype - synthetic data. Academic project, not an official Government of India website.
      </div>

      {/* Header Banner */}
      <div className="bg-white border-b-2 border-primary px-6 py-4 shadow-sm">
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded border border-primary/20 bg-primary/5 flex items-center justify-center text-primary font-bold">
              <Activity className="w-6 h-6 text-primary" />
            </div>
            <div>
              <div className="text-xl font-bold tracking-tight text-primary">NexTrial</div>
              <p className="text-xs text-text-muted">Clinical Trial Management System for Ayurvedic Research</p>
            </div>
          </div>
          <span className="text-xs font-semibold px-2 py-0.5 bg-blue-100 text-secondary border border-blue-200 rounded hidden sm:inline">
            SIH PS 26046 Aligned
          </span>
        </div>
      </div>

      {/* Centered Login / Registration Card */}
      <main className="flex-1 flex items-center justify-center p-4">
        <div className="bg-white border border-border rounded-[4px] shadow-sm max-w-md w-full p-6 sm:p-8 space-y-5">
          {/* Tab Switcher */}
          <div className="grid grid-cols-2 border border-border rounded-[4px] overflow-hidden text-xs font-bold">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
              }}
              className={`h-10 transition flex items-center justify-center gap-1.5 ${
                mode === 'login' ? 'bg-primary text-white' : 'bg-slate-50 text-text-muted hover:bg-slate-100'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setRegError('');
              }}
              className={`h-10 transition flex items-center justify-center gap-1.5 ${
                mode === 'register' ? 'bg-primary text-white' : 'bg-slate-50 text-text-muted hover:bg-slate-100'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Register</span>
            </button>
          </div>

          {mode === 'login' ? (
            <>
              <div className="border-b border-border pb-3 text-center">
                <h1 className="text-2xl font-bold text-primary">Portal Login</h1>
                <p className="text-xs text-text-muted mt-1">
                  Authorized clinical researchers and ethics committee members
                </p>
              </div>

              {error && (
                <div
                  className="bg-red-50 border border-red-300 text-status-danger px-4 py-3 rounded-[4px] text-xs flex items-start gap-2"
                  role="alert"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleLoginSubmit} className="space-y-4">
                <div className="space-y-1">
                  <label htmlFor="email-input" className="block text-xs font-bold text-text-main">
                    Email Address <span className="text-status-danger">* (required)</span>
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-text-muted absolute left-3 top-3" />
                    <input
                      id="email-input"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Enter your registered email"
                      autoComplete="email"
                      className="w-full h-10 pl-9 pr-3 rounded-[4px] border border-border focus:border-secondary focus:ring-1 focus:ring-secondary text-sm text-text-main"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="password-input" className="block text-xs font-bold text-text-main">
                    Account Password <span className="text-status-danger">* (required)</span>
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-text-muted absolute left-3 top-3" />
                    <input
                      id="password-input"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      className="w-full h-10 pl-9 pr-3 rounded-[4px] border border-border focus:border-secondary focus:ring-1 focus:ring-secondary text-sm text-text-main"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-10 bg-primary hover:bg-primary-hover text-white font-semibold text-sm rounded-[4px] flex items-center justify-center gap-2 transition"
                >
                  <span>{loading ? 'Authenticating...' : 'Sign In'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              {SHOW_DEMO_SHORTCUTS && (
                <div className="pt-4 border-t border-border space-y-2">
                  <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider text-center">
                    Quick Role Sign-In (Demo Mode Shortcuts):
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => fillCredentials('admin@nextrial.org', 'Admin@NexTrial2026!')}
                      className="p-1.5 border border-border bg-slate-50 hover:bg-blue-50 text-left rounded text-text-main font-medium"
                    >
                      👤 <strong>Admin</strong>
                    </button>
                    <button
                      type="button"
                      onClick={() => fillCredentials('pi@nextrial.org', 'PrincipalInv@NexTrial2026!')}
                      className="p-1.5 border border-border bg-slate-50 hover:bg-blue-50 text-left rounded text-text-main font-medium"
                    >
                      🎓 <strong>Principal Inv.</strong>
                    </button>
                    <button
                      type="button"
                      onClick={() => fillCredentials('coordinator@nextrial.org', 'Coordinator@NexTrial2026!')}
                      className="p-1.5 border border-border bg-slate-50 hover:bg-blue-50 text-left rounded text-text-main font-medium"
                    >
                      📋 <strong>Coordinator</strong>
                    </button>
                    <button
                      type="button"
                      onClick={() => fillCredentials('investigator@nextrial.org', 'Investigator@NexTrial2026!')}
                      className="p-1.5 border border-border bg-slate-50 hover:bg-blue-50 text-left rounded text-text-main font-medium"
                    >
                      🩺 <strong>Investigator</strong>
                    </button>
                    <button
                      type="button"
                      onClick={() => fillCredentials('recruiter@nextrial.org', 'Recruiter@NexTrial2026!')}
                      className="p-1.5 border border-border bg-slate-50 hover:bg-blue-50 text-left rounded text-text-main font-medium"
                    >
                      🔎 <strong>Recruiter</strong>
                    </button>
                    <button
                      type="button"
                      onClick={() => fillCredentials('iec@nextrial.org', 'IECMember@NexTrial2026!')}
                      className="p-1.5 border border-border bg-slate-50 hover:bg-blue-50 text-left rounded text-text-main font-medium"
                    >
                      ⚖️ <strong>IEC Member</strong>
                    </button>
                    <button
                      type="button"
                      onClick={() => fillCredentials('pvofficer@nextrial.org', 'PVOfficer@NexTrial2026!')}
                      className="p-1.5 border border-border bg-slate-50 hover:bg-blue-50 text-left rounded text-text-main font-medium"
                    >
                      💊 <strong>PV Officer</strong>
                    </button>
                    <button
                      type="button"
                      onClick={() => fillCredentials('dsmb@nextrial.org', 'DSMBReviewer@NexTrial2026!')}
                      className="p-1.5 border border-border bg-slate-50 hover:bg-blue-50 text-left rounded text-text-main font-medium"
                    >
                      📊 <strong>DSMB Chair</strong>
                    </button>
                  </div>
                </div>
              )}

              <div className="text-center text-xs text-text-muted">
                Need access?{' '}
                <button
                  type="button"
                  onClick={() => setMode('register')}
                  className="text-primary font-semibold hover:underline"
                >
                  Request an account
                </button>{' '}
                or contact your administrator.
              </div>
            </>
          ) : (
            <>
              <div className="border-b border-border pb-3 text-center">
                <h1 className="text-2xl font-bold text-primary">Request Account</h1>
                <p className="text-xs text-text-muted mt-1">
                  New accounts start as Pending and require Administrator approval &amp; role assignment.
                </p>
              </div>

              {regError && (
                <div
                  className="bg-red-50 border border-red-300 text-status-danger px-4 py-3 rounded-[4px] text-xs flex items-start gap-2"
                  role="alert"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <span>{regError}</span>
                </div>
              )}

              {regSuccess && (
                <div
                  className="bg-emerald-50 border border-emerald-300 text-status-success px-4 py-3 rounded-[4px] text-xs flex items-start gap-2"
                  role="status"
                >
                  <CheckCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="font-bold">Registration Pending Approval</p>
                    <p className="mt-0.5">{regSuccess}</p>
                  </div>
                </div>
              )}

              <form onSubmit={handleRegisterSubmit} className="space-y-3.5">
                <div className="space-y-1">
                  <label htmlFor="reg-name" className="block text-xs font-bold text-text-main">
                    Full Name <span className="text-status-danger">* (required)</span>
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-text-muted absolute left-3 top-3" />
                    <input
                      id="reg-name"
                      type="text"
                      required
                      minLength={2}
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      placeholder="Dr. Ananya Sharma"
                      className="w-full h-10 pl-9 pr-3 rounded-[4px] border border-border focus:border-secondary focus:ring-1 focus:ring-secondary text-sm text-text-main"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="reg-email" className="block text-xs font-bold text-text-main">
                    Email Address <span className="text-status-danger">* (required)</span>
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-text-muted absolute left-3 top-3" />
                    <input
                      id="reg-email"
                      type="email"
                      required
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      placeholder="researcher@institution.org"
                      className="w-full h-10 pl-9 pr-3 rounded-[4px] border border-border focus:border-secondary focus:ring-1 focus:ring-secondary text-sm text-text-main"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="reg-password" className="block text-xs font-bold text-text-main">
                    Password <span className="text-status-danger">* (required)</span>
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-text-muted absolute left-3 top-3" />
                    <input
                      id="reg-password"
                      type="password"
                      required
                      minLength={8}
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      placeholder="Create a strong password"
                      autoComplete="new-password"
                      className="w-full h-10 pl-9 pr-3 rounded-[4px] border border-border focus:border-secondary focus:ring-1 focus:ring-secondary text-sm text-text-main"
                    />
                  </div>
                  <p className="text-[11px] text-text-muted">
                    At least 8 characters with uppercase, lowercase, number, and special symbol.
                  </p>
                </div>

                <div className="space-y-1">
                  <label htmlFor="reg-confirm-password" className="block text-xs font-bold text-text-main">
                    Confirm Password <span className="text-status-danger">* (required)</span>
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-text-muted absolute left-3 top-3" />
                    <input
                      id="reg-confirm-password"
                      type="password"
                      required
                      minLength={8}
                      value={regConfirmPassword}
                      onChange={(e) => setRegConfirmPassword(e.target.value)}
                      placeholder="Re-enter your password"
                      autoComplete="new-password"
                      className="w-full h-10 pl-9 pr-3 rounded-[4px] border border-border focus:border-secondary focus:ring-1 focus:ring-secondary text-sm text-text-main"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={regLoading}
                  className="w-full h-10 bg-primary hover:bg-primary-hover text-white font-semibold text-sm rounded-[4px] flex items-center justify-center gap-2 transition"
                >
                  <span>{regLoading ? 'Submitting Request...' : 'Submit Registration'}</span>
                  <UserPlus className="w-4 h-4" />
                </button>
              </form>

              <div className="text-center text-xs text-text-muted">
                Already approved?{' '}
                <button
                  type="button"
                  onClick={() => setMode('login')}
                  className="text-primary font-semibold hover:underline"
                >
                  Sign In here
                </button>
              </div>
            </>
          )}
        </div>
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-border py-4 px-6 text-center text-xs text-text-muted">
        Academic prototype. Not an official Government of India website.
      </footer>
    </div>
  );
}
