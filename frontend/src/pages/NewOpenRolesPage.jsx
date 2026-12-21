import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useCandidateAuth } from '../context/CandidateAuthContext';
import { NEW_OPEN_ROLES_HTML } from './newOpenRolesMarkup';
import { mountOpenRolesEngine } from './newOpenRolesEngine';
import SEOHead from '../components/SEOHead';
import { request } from '../api/client';
import { loadOpenRoles } from '../utils/loadOpenRoles';
import { Backdrop } from '../components/landing/Backdrop';
import { WaitlistModal } from '../components/landing/WaitlistModal';
import CandidateAuthModal from '../components/CandidateAuthModal';
import './NewOpenRolesPage.css';

export default function NewOpenRolesPage({ enabled = true }) {
  const containerRef = useRef(null);
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const showTalentPool = enabled && new URLSearchParams(search).get('join') === 'talent-pool';
  const closeTalentPool = useCallback(() => {
    const params = new URLSearchParams(search);
    params.delete('join');
    navigate({ pathname, search: params.toString(), hash }, { replace: true, preventScrollReset: true });
  }, [hash, navigate, pathname, search]);
  const candidateAuth = useCandidateAuth();
  const candidateUser = candidateAuth?.candidateUser;
  const candidateAuthRef = useRef(candidateAuth);
  candidateAuthRef.current = candidateAuth;

  const [showAuthModal, setShowAuthModal] = useState(false);
  const pendingApplyRef = useRef(null);
  const handleStartAiInterviewRef = useRef(null);
  const markup = useMemo(() => ({ __html: NEW_OPEN_ROLES_HTML }), []);

  const formatSkills = (sk, fallback = '') => {
    if (Array.isArray(sk)) return sk.map(s => (typeof s === 'string' ? s : s?.name || '')).filter(Boolean).join(', ');
    if (typeof sk === 'string') return sk;
    return fallback;
  };

  const syncCandidateProfileToLocal = useCallback((candidate) => {
    if (!candidate) return;
    try {
      const existing = JSON.parse(localStorage.getItem('tj-profile') || '{}');
      const details = candidate.details || {};
      const projects = details.projects || candidate.projects || existing.projects || [];
      const projectSkills = projects.flatMap(p => (Array.isArray(p.technologies) ? p.technologies : [p.technologies || '']));
      const githubEvidence = details.github_evidence || candidate.github_evidence || existing.github_evidence || null;
      const githubUrl = details.github_url || candidate.github_url || existing.github_url || '';
      const githubSkills = (githubEvidence?.top_repos || []).flatMap(r => r.languages || []);

      const rawSkills = formatSkills(candidate.skills, candidate.title || existing.skills || '');
      const allSkills = Array.from(new Set([
        ...rawSkills.split(/[,;\n]+/).map(s => s.trim()),
        ...projectSkills.map(s => String(s).trim()),
        ...githubSkills.map(s => String(s).trim()),
        candidate.candidate_title || candidate.title || '',
      ])).filter(Boolean);

      const updated = {
        ...existing,
        name:
          candidate.candidate_name ||
          candidate.name ||
          (candidate.candidate_email ? candidate.candidate_email.split('@')[0] : 'Candidate'),
        skills: allSkills.join(', '),
        skillsList: allSkills,
        projects,
        github_url: githubUrl,
        github_evidence: githubEvidence,
        mode: details.preferred_mode || candidate.preferred_mode || existing.mode || '',
        city: details.city || candidate.location || existing.city || '',
        level: details.experience_level || candidate.experience_level || existing.level || '',
      };
      localStorage.setItem('tj-profile', JSON.stringify(updated));
    } catch (e) {}
  }, []);

  const updateHeaderAuthDOM = useCallback((user) => {
    const signinEl = containerRef.current ? containerRef.current.querySelector('#signin') : document.getElementById('signin');
    const meEl = containerRef.current ? containerRef.current.querySelector('#me') : document.getElementById('me');
    const meNameEl = containerRef.current ? containerRef.current.querySelector('#me-name') : document.getElementById('me-name');
    const meAvEl = containerRef.current ? containerRef.current.querySelector('#me-av') : document.getElementById('me-av');
    const drawerAvEl = containerRef.current ? containerRef.current.querySelector('#drawer-av') : document.getElementById('drawer-av');
    const drawerNameEl = containerRef.current ? containerRef.current.querySelector('#drawer-name') : document.getElementById('drawer-name');
    const drawerEmailEl = containerRef.current ? containerRef.current.querySelector('#drawer-email') : document.getElementById('drawer-email');
    const secEl = containerRef.current ? containerRef.current.querySelector('#sug') : document.getElementById('sug');
    const tabsEl = containerRef.current ? containerRef.current.querySelector('#tabs') : document.getElementById('tabs');

    if (user) {
      if (signinEl) { signinEl.hidden = true; signinEl.style.display = 'none'; }
      if (meEl) { meEl.hidden = false; meEl.style.display = 'inline-flex'; }
      if (tabsEl) { tabsEl.hidden = false; tabsEl.style.display = ''; }
      const displayName = user.candidate_name || user.name || (user.candidate_email ? user.candidate_email.split('@')[0] : 'Candidate');
      const email = user.candidate_email || user.email || '';
      const initial = (displayName.charAt(0) || 'C').toUpperCase();
      const photo = user.picture || user.avatar_url;
      if (meNameEl) meNameEl.textContent = displayName;
      if (meAvEl) {
        if (photo) {
          meAvEl.innerHTML = `<img src="${photo}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" />`;
        } else {
          meAvEl.textContent = initial;
        }
      }
      if (drawerAvEl) {
        if (photo) {
          drawerAvEl.innerHTML = `<img src="${photo}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" />`;
        } else {
          drawerAvEl.textContent = initial;
        }
      }
      if (drawerNameEl) drawerNameEl.textContent = displayName;
      if (drawerEmailEl) drawerEmailEl.textContent = email;
      if (secEl) { secEl.hidden = false; secEl.style.display = ''; }
      document.body.classList.add('has-sug');
    } else {
      if (signinEl) { signinEl.hidden = false; signinEl.style.display = ''; }
      if (meEl) { meEl.hidden = true; meEl.style.display = 'none'; }
      if (tabsEl) { tabsEl.hidden = true; tabsEl.style.display = 'none'; }
      if (secEl) { secEl.hidden = true; secEl.style.display = 'none'; }
      if (drawerAvEl) drawerAvEl.textContent = 'C';
      if (drawerNameEl) drawerNameEl.textContent = 'Candidate';
      if (drawerEmailEl) drawerEmailEl.textContent = '';
      document.body.classList.remove('has-sug', 'show-roles', 'show-saved', 'show-interview');
    }
  }, []);

  const handleCandidateAuthSuccess = useCallback((candidate) => {
    if (!candidate) return;
    syncCandidateProfileToLocal(candidate);
    try {
      const stored = JSON.parse(localStorage.getItem('tj-profile') || '{}');
      if (window.TJ && window.TJ.setAuth) {
        window.TJ.setAuth(stored);
      }
      updateHeaderAuthDOM(candidate);
      if (pendingApplyRef.current) {
        const pending = pendingApplyRef.current;
        pendingApplyRef.current = null;
        if (window.TJ && window.TJ.addApply && pending.slug) {
          window.TJ.addApply(pending.slug);
        }
        const cEmail = candidate.candidate_email || candidate.email || '';
        const cName = candidate.candidate_name || candidate.name || 'Candidate';
        if (cEmail && pending.slug) {
          fetch('/api/interviews/candidate/attend-ai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: cEmail, name: cName, slug: pending.slug, title: pending.title, company: pending.company }),
          }).catch(() => {});
        }
        const applyBtns = document.querySelectorAll('[data-apply]');
        applyBtns.forEach((btn) => {
          btn.setAttribute('data-applied', 'true');
          btn.classList.add('applied-attend-btn');
          if (btn.classList.contains('block')) {
            btn.innerHTML = '<span class="iv-ai-play"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display:inline-block;vertical-align:-2px;margin-right:6px;"><polygon points="5 3 19 12 5 21 5 3"/></svg></span> Attend AI Interview &rarr;';
            if (!btn.parentElement?.querySelector('.cancel-interview-btn')) {
              const cancelBtn = document.createElement('button');
              cancelBtn.type = 'button';
              cancelBtn.className = 'cancel-interview-btn';
              cancelBtn.textContent = 'Cancel Interview';
              cancelBtn.style.cssText = 'width:100%;margin-top:8px;padding:11px 18px;border-radius:999px;border:1px solid rgba(225,29,72,0.35);background:rgba(225,29,72,0.08);color:#e11d48;font-weight:700;font-size:14px;cursor:pointer;transition:all 0.15s ease;';
              cancelBtn.onclick = async (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                if (!window.confirm('Are you sure you want to cancel this interview?')) return;
                try {
                  const auth = candidateAuthRef.current;
                  const cEmail = (auth?.candidateUser?.candidate_email || auth?.candidateUser?.email || '').trim().toLowerCase();
                  const slug = btn.getAttribute('data-apply') || pending?.slug || '';
                  if (cEmail && slug) {
                    const portalRes = await fetch(`${API_BASE_URL}/api/interviews/candidate/portal?email=${encodeURIComponent(cEmail)}`);
                    if (portalRes.ok) {
                      const portalData = await portalRes.json();
                      const match = (portalData.rounds || []).find((r) => (r.requisition_id === slug || r.slug === slug) && !['completed', 'evaluated', 'cancelled'].includes(String(r.status || '').toLowerCase()));
                      if (match?.id) {
                        await fetch(`${API_BASE_URL}/api/interviews/candidate/portal/${match.id}/cancel`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ email: cEmail, token: match.candidate_token || '' }),
                        });
                      }
                    }
                  }
                  btn.removeAttribute('data-applied');
                  btn.classList.remove('applied-attend-btn');
                  btn.innerHTML = 'Apply for this role &rarr;';
                  cancelBtn.remove();
                  const toastEl = document.getElementById('dtoast');
                  if (toastEl) {
                    toastEl.textContent = 'Interview cancelled.';
                    toastEl.classList.add('on');
                    setTimeout(() => toastEl.classList.remove('on'), 3000);
                  }
                } catch (_) {}
              };
              btn.insertAdjacentElement('afterend', cancelBtn);
            }
          } else {
            btn.innerHTML = '<span class="iv-ai-play"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display:inline-block;vertical-align:-2px;margin-right:6px;"><polygon points="5 3 19 12 5 21 5 3"/></svg></span> Attend AI Interview';
          }
        });
        const toastEl = document.getElementById('dtoast');
        if (toastEl) {
          toastEl.textContent = 'Applied successfully! Please attend your AI Interview for validation to fast-track your profile.';
          toastEl.classList.add('on');
          setTimeout(() => toastEl.classList.remove('on'), 4000);
        }
      }
    } catch (e) {}
  }, [syncCandidateProfileToLocal, updateHeaderAuthDOM]);

  // Mount engine once
  useEffect(() => {
    if (!enabled || !containerRef.current) return;

    document.body.classList.add('new-open-roles-active');

    let cancelObserver = null;
    const attachCancelBtnIfApplied = () => {
      const appliedBtns = document.querySelectorAll('[data-apply].block[data-applied="true"], .block.applied-attend-btn');
      if (!appliedBtns.length) return;
      if (cancelObserver) cancelObserver.disconnect();
      appliedBtns.forEach((btn) => {
        if (btn.parentElement?.querySelector('.cancel-interview-btn')) return;
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'cancel-interview-btn';
        cancelBtn.textContent = 'Cancel Interview';
        cancelBtn.style.cssText = 'width:100%;margin-top:8px;padding:11px 18px;border-radius:999px;border:1px solid rgba(225,29,72,0.35);background:rgba(225,29,72,0.08);color:#e11d48;font-weight:700;font-size:14px;cursor:pointer;transition:all 0.15s ease;';
        cancelBtn.onclick = async (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (!window.confirm('Are you sure you want to cancel this interview?')) return;
          try {
            const auth = candidateAuthRef.current;
            const cEmail = (auth?.candidateUser?.candidate_email || auth?.candidateUser?.email || '').trim().toLowerCase();
            const slug = btn.getAttribute('data-apply') || '';
            if (cEmail && slug) {
              const portalRes = await fetch(`${API_BASE_URL}/api/interviews/candidate/portal?email=${encodeURIComponent(cEmail)}`);
              if (portalRes.ok) {
                const portalData = await portalRes.json();
                const match = (portalData.rounds || []).find((r) => (r.requisition_id === slug || r.slug === slug) && !['completed', 'evaluated', 'cancelled'].includes(String(r.status || '').toLowerCase()));
                if (match?.id) {
                  await fetch(`${API_BASE_URL}/api/interviews/candidate/portal/${match.id}/cancel`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: cEmail, token: match.candidate_token || '' }),
                  });
                }
              }
            }
            btn.removeAttribute('data-applied');
            btn.classList.remove('applied-attend-btn');
            btn.innerHTML = 'Apply for this role &rarr;';
            cancelBtn.remove();
            const toastEl = document.getElementById('dtoast');
            if (toastEl) {
              toastEl.textContent = 'Interview cancelled.';
              toastEl.classList.add('on');
              setTimeout(() => toastEl.classList.remove('on'), 3000);
            }
          } catch (_) {}
        };
        btn.insertAdjacentElement('afterend', cancelBtn);
      });
      if (cancelObserver && containerRef.current) {
        cancelObserver.observe(containerRef.current, { childList: true, subtree: true });
      }
    };

    attachCancelBtnIfApplied();
    cancelObserver = new MutationObserver(attachCancelBtnIfApplied);
    cancelObserver.observe(containerRef.current, { childList: true, subtree: true });

    const handleStartAiInterview = async ({ slug, title, company, roundId, token }) => {
      const cand = candidateAuthRef.current?.candidateUser || (() => {
        try {
          const u = JSON.parse(localStorage.getItem('candidate_profile_user') || '{}');
          if (u && (u.candidate_email || u.email)) return u;
        } catch (_) {}
        return null;
      })();

      if (!cand || (!cand.candidate_email && !cand.email)) {
        pendingApplyRef.current = { slug, title, company, roundId, token };
        setShowAuthModal(true);
        return;
      }

      const email = cand.candidate_email || cand.email;
      const name = cand.candidate_name || cand.name || 'Candidate';

      if (roundId) {
        let tok = token;
        if (!tok && window.TJ_ROUNDS) {
          const m = window.TJ_ROUNDS.find((r) => r.id === roundId || r.round_id === roundId);
          if (m && m.candidate_token) tok = m.candidate_token;
        }
        if (!tok) {
          try {
            const res = await fetch('/api/interviews/candidate/attend-ai', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email, name, slug, title, company, round_id: roundId }),
            });
            const data = await res.json();
            if (data && data.candidate_token) tok = data.candidate_token;
          } catch (_) {}
        }
        const tokParam = tok ? `&token=${encodeURIComponent(tok)}` : '';
        navigate(`/interview/ai/${roundId}?role=candidate&name=${encodeURIComponent(name)}${tokParam}`);
        return;
      }

      try {
        const res = await fetch('/api/interviews/candidate/attend-ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, name, slug, title, company }),
        });
        const data = await res.json();
        if (data && data.meeting_link) {
          navigate(data.meeting_link);
        } else if (data && data.round_id) {
          navigate(`/interview/ai/${data.round_id}?role=candidate&name=${encodeURIComponent(name)}&token=${encodeURIComponent(data.candidate_token || '')}`);
        } else {
          navigate('/interview/candidate');
        }
      } catch (err) {
        console.error('Failed to start AI interview:', err);
        navigate('/interview/candidate');
      }
    };

    handleStartAiInterviewRef.current = handleStartAiInterview;

    const unmountEngine = mountOpenRolesEngine(containerRef.current, {
      loadRoles: () => loadOpenRoles(request),
      getCandidateUser: () => candidateAuthRef.current?.candidateUser,
      onOpenAuth: (pendingRole) => {
        if (pendingRole) pendingApplyRef.current = pendingRole;
        setShowAuthModal(true);
      },
      onHomeClick: () => navigate('/'),
      onStartAiInterview: handleStartAiInterview,
      onLogout: () => {
        try {
          if (candidateAuthRef.current?.logout) candidateAuthRef.current.logout();
        } catch (e) {}
        try {
          localStorage.removeItem('tj-profile');
          localStorage.removeItem('candidate_profile_user');
          localStorage.removeItem('candidate_profile_token');
          sessionStorage.removeItem('termjobs_candidate_session');
        } catch (e) {}
        pendingApplyRef.current = null;
        if (window.TJ && window.TJ.setAuth) {
          window.TJ.setAuth(null);
        }
        updateHeaderAuthDOM(null);
      },
    });

    const handleInterceptClick = (e) => {
      const signinBtn = e.target.closest('#signin, [data-signin]');
      if (signinBtn) {
        e.preventDefault();
        setShowAuthModal(true);
        return;
      }
      const avBtn = e.target.closest('#av-trigger, #d-av-trigger, .profile-trigger-btn, .av-btn');
      if (avBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (window.TJ && window.TJ.toggleDrawer) window.TJ.toggleDrawer(avBtn);
        else if (window.TJ && window.TJ.openDrawer) window.TJ.openDrawer(avBtn);
        return;
      }
      const drawerCloseBtn = e.target.closest('#drawer-close, #profile-drawer-backdrop');
      if (drawerCloseBtn) {
        e.preventDefault();
        if (window.TJ && window.TJ.closeDrawer) window.TJ.closeDrawer();
        return;
      }
      const drawerViewProfile = e.target.closest('#drawer-view-profile');
      if (drawerViewProfile) {
        e.preventDefault();
        if (window.TJ && window.TJ.openProfile) window.TJ.openProfile();
        return;
      }
      const drawerEditPref = e.target.closest('#drawer-edit-pref');
      if (drawerEditPref) {
        e.preventDefault();
        if (window.TJ && window.TJ.closeDrawer) window.TJ.closeDrawer();
        if (window.TJ && window.TJ.openModal) window.TJ.openModal();
        return;
      }
      const drawerIvNav = e.target.closest('#drawer-interviews-nav');
      if (drawerIvNav) {
        e.preventDefault();
        if (window.TJ && window.TJ.closeDrawer) window.TJ.closeDrawer();
        const tab = document.querySelector('.tab[data-v="interview"]');
        if (tab) tab.click();
        return;
      }
      const signoutBtn = e.target.closest('#signout, #d-signout, #drawer-signout, #profile-side-logout, #profile-bar-logout');
      if (signoutBtn) {
        e.preventDefault();
        if (window.TJ && window.TJ.closeDrawer) window.TJ.closeDrawer();
        if (window.TJ && window.TJ.closeProfile) window.TJ.closeProfile();
        try {
          if (candidateAuthRef.current?.logout) candidateAuthRef.current.logout();
        } catch (e) {}
        try {
          localStorage.removeItem('tj-profile');
          localStorage.removeItem('candidate_profile_user');
          localStorage.removeItem('candidate_profile_token');
        } catch (e) {}
        if (window.TJ && window.TJ.setAuth) {
          window.TJ.setAuth(null);
        }
        updateHeaderAuthDOM(null);
        return;
      }
      const brandLink = e.target.closest('a.brand');
      if (brandLink) {
        if (brandLink.closest('#detail, #profile-page')) return;
        e.preventDefault();
        navigate('/');
        return;
      }
      const ivLink = e.target.closest('a[href^="/interview"]');
      if (ivLink) {
        e.preventDefault();
        const href = ivLink.getAttribute('href');
        if (href) navigate(href);
        return;
      }
      const aiBtn = e.target.closest('.iv-attend-ai, [data-start-ai]');
      if (aiBtn) {
        e.preventDefault();
        const slug = aiBtn.dataset.slug || '';
        const title = aiBtn.dataset.title || '';
        const company = aiBtn.dataset.company || '';
        const roundId = aiBtn.dataset.round || '';
        const token = aiBtn.dataset.token || '';
        handleStartAiInterview({ slug, title, company, roundId, token });
        return;
      }
      const jumpRoles = e.target.closest('[data-jump="open-roles"]');
      if (jumpRoles) {
        e.preventDefault();
        document.body.classList.remove('show-saved', 'show-interview');
        document.body.classList.add('show-roles');
        const t = document.getElementById('open-roles');
        if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    };

    const container = containerRef.current;
    if (container) {
      container.addEventListener('click', handleInterceptClick);
    }

    return () => {
      document.body.classList.remove(
        'new-open-roles-active',
        'has-sug',
        'show-roles',
        'show-saved',
        'show-interview',
        'sv-none',
        'iv-none',
        'detail',
        'on-profile'
      );
      if (container) {
        container.removeEventListener('click', handleInterceptClick);
      }
      if (cancelObserver) {
        cancelObserver.disconnect();
      }
      if (typeof unmountEngine === 'function') {
        unmountEngine();
      }
    };
  }, [enabled, navigate, updateHeaderAuthDOM]);

  // Synchronize candidate user state changes with DOM & Engine
  useEffect(() => {
    if (!enabled || !containerRef.current) return;

    if (candidateUser) {
      syncCandidateProfileToLocal(candidateUser);
      try {
        const stored = JSON.parse(localStorage.getItem('tj-profile') || '{}');
        if (window.TJ && window.TJ.setAuth) {
          window.TJ.setAuth(stored);
        }
        if (window.TJ && window.TJ.drawInterviews) {
          window.TJ.drawInterviews();
        }
      } catch (e) {}
      updateHeaderAuthDOM(candidateUser);
    } else {
      const hasToken = Boolean(localStorage.getItem('candidate_profile_token'));
      if (!hasToken) {
        try {
          localStorage.removeItem('tj-profile');
          localStorage.removeItem('candidate_profile_user');
        } catch (e) {}
        if (window.TJ && window.TJ.setAuth) {
          window.TJ.setAuth(null);
        }
        updateHeaderAuthDOM(null);
      }
    }
  }, [candidateUser, enabled, syncCandidateProfileToLocal, updateHeaderAuthDOM]);

  return (
    <div className="new-open-roles-page min-h-screen relative overflow-x-hidden bg-paper text-ink">
      {/* Landing page background backdrop system */}
      <Backdrop active={enabled} fixed={false} />

      {enabled && (
        <SEOHead
          title="Open Roles – TermJobs"
          description="Explore high-impact contract and permanent opportunities on TermJobs. Match your skills, save roles, and apply directly."
          canonicalUrl="https://www.termjobs.in/open-roles"
        />
      )}

      <div
        ref={containerRef}
        className="new-open-roles-inner relative z-10"
        onClick={(event) => {
          const link = event.target.closest('[data-join-talent-pool]');
          if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigate(link.getAttribute('href'), { preventScrollReset: true });
        }}
        dangerouslySetInnerHTML={markup}
      />

      {showTalentPool && (
        <WaitlistModal
          onClose={closeTalentPool}
          talent
          candidate={candidateUser}
          hasResume={candidateAuth?.hasResume}
        />
      )}

      {/* Candidate Sign-In / Create Profile Authentication Modal */}
      <CandidateAuthModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        onSuccess={handleCandidateAuthSuccess}
      />
    </div>
  );
}
