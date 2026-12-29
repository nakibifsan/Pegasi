import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Bug,
  Check,
  Coffee,
  Copy,
  CreditCard,
  ExternalLink,
  FileText,
  Lightbulb,
  Lock,
  Mail,
  Phone,
  Send,
  Upload,
  X,
} from 'lucide-react';
import { APP_NAME, CONTACT_INFO } from '../config/app';
import { SegmentedControl, SPRING_GENTLE, SPRING_SNAPPY } from './LiquidUI';

type FeedbackKind = 'bug' | 'idea';
type DonationFrequency = 'once' | 'monthly';
type DonationCurrency = 'USD' | 'BDT';
type DonationStep = 'amount' | 'pay';
type PaymentGateway = 'supportkori' | 'paypal';
type MobileSection = 'contact' | 'feedback' | 'donate';

interface AttachedFile {
  id: string;
  file: File;
  previewUrl: string | null;
}

interface PayPalSdkApi {
  HostedButtons?: (options: { hostedButtonId: string }) => {
    render: (selector: string) => Promise<void> | void;
  };
  Buttons?: (options: {
    style?: Record<string, string | number>;
    createOrder: (
      data: unknown,
      actions: {
        order: {
          create: (payload: {
            purchase_units: Array<{
              description?: string;
              amount: { currency_code: string; value: string };
            }>;
          }) => Promise<string>;
        };
      }
    ) => Promise<string>;
    onApprove: (
      data: unknown,
      actions: { order: { capture: () => Promise<unknown> } }
    ) => Promise<void>;
    onError?: () => void;
  }) => {
    render: (selector: string) => Promise<void> | void;
  };
}

declare global {
  interface Window {
    paypal?: PayPalSdkApi;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMoney(amount: number, currency: DonationCurrency): string {
  if (currency === 'BDT') {
    return `৳${Math.round(amount).toLocaleString('en-US')}`;
  }
  const rounded = Math.round(amount * 100) / 100;
  return `$${Number.isInteger(rounded) ? rounded.toLocaleString('en-US') : rounded.toFixed(2)}`;
}

const GithubMark: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
  </svg>
);

export const ContactPage: React.FC = () => {
  // Mobile single-section view keeps the contact page static (non-scrollable) even on small screens
  const [mobileSection, setMobileSection] = useState<MobileSection>('contact');

  // Copy feedback for contact & checkout helper items
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Bug / Idea form state
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind>('bug');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [attachments, setAttachments] = useState<AttachedFile[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formSuccessMsg, setFormSuccessMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentsRef = useRef<AttachedFile[]>([]);

  // Donation flow state (in-page 2-step checkout)
  const [donationStep, setDonationStep] = useState<DonationStep>('amount');
  const [mobileDonateView, setMobileDonateView] = useState<'amount' | 'details'>('amount');
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false
  );
  const [donationFreq, setDonationFreq] = useState<DonationFrequency>('once');
  const [currency, setCurrency] = useState<DonationCurrency>('BDT');
  const [usdToBdtRate, setUsdToBdtRate] = useState<number>(CONTACT_INFO.defaultUsdToBdtRate);
  const [selectedPreset, setSelectedPreset] = useState<number | null>(500);
  const [customAmount, setCustomAmount] = useState('');
  const [donationError, setDonationError] = useState<string | null>(null);

  // Step 2: Optional donor info (skippable)
  const [donorName, setDonorName] = useState('');
  const [donorEmail, setDonorEmail] = useState('');
  const [donorNote, setDonorNote] = useState('');
  const [donorError, setDonorError] = useState<string | null>(null);

  // Step 2: Payment gateway + inline PayPal SDK
  const [gateway, setGateway] = useState<PaymentGateway>('supportkori');
  const [supportKoriOpened, setSupportKoriOpened] = useState(false);
  const [paypalStatus, setPaypalStatus] = useState<'idle' | 'loading' | 'ready' | 'error' | 'paid'>(
    'idle'
  );

  // Currency & amount helpers
  const activePresets =
    currency === 'USD' ? CONTACT_INFO.donationPresetsUsd : CONTACT_INFO.donationPresetsBdt;

  const activeDonationAmount = (() => {
    const parsed = Number.parseFloat(customAmount);
    if (customAmount.trim() !== '' && Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    return selectedPreset ?? 0;
  })();

  const amountInUsd =
    currency === 'USD' ? activeDonationAmount : activeDonationAmount / usdToBdtRate;
  const amountInBdt =
    currency === 'BDT' ? activeDonationAmount : activeDonationAmount * usdToBdtRate;
  const supportKoriCoffees = Math.max(1, Math.round(amountInBdt / CONTACT_INFO.supportKoriUnitBdt));
  const cleanUsdValue = Math.max(1, Math.round(amountInUsd * 100) / 100).toFixed(2);

  const activePaypalButtonId =
    donationFreq === 'monthly'
      ? CONTACT_INFO.paypalMonthlyButtonId
      : CONTACT_INFO.paypalOnceButtonId;
  const paypalActionUrl =
    donationFreq === 'monthly'
      ? CONTACT_INFO.paypalMonthlyActionUrl
      : CONTACT_INFO.paypalOnceActionUrl;
  const paypalMountId = `paypal-inline-${activePaypalButtonId}`;

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => {
    return () => {
      for (const item of attachmentsRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Softly refresh live USD -> BDT rate (falls back silently to defaultUsdToBdtRate if offline)
  useEffect(() => {
    let active = true;
    fetch('https://open.er-api.com/v6/latest/USD')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { rates?: { BDT?: number } } | null) => {
        const rate = data?.rates?.BDT;
        if (active && typeof rate === 'number' && Number.isFinite(rate) && rate > 50 && rate < 300) {
          setUsdToBdtRate(Math.round(rate * 100) / 100);
        }
      })
      .catch(() => {
        // Keep fallback rate
      });
    return () => {
      active = false;
    };
  }, []);

  // Render PayPal SDK directly INSIDE Step 2 (no tab redirect, unclipped full height)
  useEffect(() => {
    if (donationStep !== 'pay' || gateway !== 'paypal') return;

    let cancelled = false;
    const hasRestClient = Boolean(CONTACT_INFO.paypalRestClientId);
    const scriptId = hasRestClient ? 'pegasi-paypal-rest-sdk' : 'pegasi-paypal-hosted-sdk';
    const sdkSrc = hasRestClient
      ? `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(CONTACT_INFO.paypalRestClientId)}&components=buttons&disable-funding=venmo&currency=USD`
      : CONTACT_INFO.paypalHostedSdkUrl;

    const mountSelector = `#${paypalMountId}`;
    const usdStr = Math.max(1, Math.round(amountInUsd * 100) / 100).toFixed(2);

    const renderWidget = () => {
      if (cancelled) return;
      const host = document.getElementById(paypalMountId);
      if (!host) return;
      host.innerHTML = '';

      try {
        if (hasRestClient && window.paypal?.Buttons) {
          const maybePromise = window.paypal
            .Buttons({
              style: { layout: 'vertical', color: 'black', shape: 'pill', label: 'donate', height: 40 },
              createOrder: (_data, actions) =>
                actions.order.create({
                  purchase_units: [
                    {
                      description: `Support ${APP_NAME}${donorNote.trim() ? `: ${donorNote.trim().slice(0, 80)}` : ''}`,
                      amount: { currency_code: 'USD', value: usdStr },
                    },
                  ],
                }),
              onApprove: async (_data, actions) => {
                await actions.order.capture();
                if (!cancelled) setPaypalStatus('paid');
              },
              onError: () => {
                if (!cancelled) setPaypalStatus('error');
              },
            })
            .render(mountSelector);

          if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
            (maybePromise as Promise<void>)
              .then(() => {
                if (!cancelled) setPaypalStatus('ready');
              })
              .catch(() => {
                if (!cancelled) setPaypalStatus('error');
              });
          } else {
            setPaypalStatus('ready');
          }
          return;
        }

        if (window.paypal?.HostedButtons) {
          const maybePromise = window.paypal
            .HostedButtons({ hostedButtonId: activePaypalButtonId })
            .render(mountSelector);

          if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
            (maybePromise as Promise<void>)
              .then(() => {
                if (!cancelled) setPaypalStatus('ready');
              })
              .catch(() => {
                if (!cancelled) setPaypalStatus('error');
              });
          } else {
            setPaypalStatus('ready');
          }
          return;
        }

        setPaypalStatus('error');
      } catch {
        if (!cancelled) setPaypalStatus('error');
      }
    };

    const existingReady = hasRestClient
      ? Boolean(window.paypal?.Buttons)
      : Boolean(window.paypal?.HostedButtons);

    if (existingReady) {
      const timer = window.setTimeout(renderWidget, 0);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }

    let script = document.getElementById(scriptId) as HTMLScriptElement | null;
    const onLoad = () => renderWidget();
    const onError = () => {
      if (!cancelled) setPaypalStatus('error');
    };

    if (!script) {
      script = document.createElement('script');
      script.id = scriptId;
      script.src = sdkSrc;
      script.crossOrigin = 'anonymous';
      script.async = true;
      document.head.appendChild(script);
    }

    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);

    return () => {
      cancelled = true;
      script?.removeEventListener('load', onLoad);
      script?.removeEventListener('error', onError);
    };
  }, [donationStep, gateway, activePaypalButtonId, paypalMountId, amountInUsd, donorNote]);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const addFiles = (files: FileList | File[]) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;

    setAttachments((prev) => {
      const remainingSlots = Math.max(0, 4 - prev.length);
      const next = incoming.slice(0, remainingSlots).map((file, idx) => ({
        id: `${Date.now()}_${idx}_${file.name}`,
        file,
        previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
      }));
      return [...prev, ...next];
    });
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((a) => a.id !== id);
    });
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length) {
      addFiles(e.dataTransfer.files);
    }
  };

  const buildReportBody = () => {
    const lines = [
      `Type: ${feedbackKind === 'bug' ? 'Bug Report' : 'Feature Idea'}`,
      `From: ${name.trim() || 'Anonymous'}${email.trim() ? ` <${email.trim()}>` : ''}`,
      '',
      description.trim(),
    ];
    if (attachments.length > 0) {
      lines.push(
        '',
        `Attached files (${attachments.length}): ${attachments.map((a) => a.file.name).join(', ')}`,
        '(Please attach these files to this email before sending.)'
      );
    }
    return lines.join('\n');
  };

  const handleFeedbackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccessMsg(null);

    if (!title.trim()) {
      setFormError('Please enter a short title.');
      return;
    }
    if (!description.trim()) {
      setFormError('Please describe the bug or idea.');
      return;
    }
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setFormError('Please enter a valid email address.');
      return;
    }

    const webhookUrl = CONTACT_INFO.feedbackWebhookUrl;
    if (webhookUrl) {
      setFormSubmitting(true);
      try {
        const formData = new FormData();
        formData.append(
          'form_name',
          feedbackKind === 'bug' ? `${APP_NAME} Bug Report` : `${APP_NAME} Feature Idea`
        );
        formData.append('name', name.trim() || 'Anonymous');
        if (email.trim()) formData.append('email', email.trim());
        formData.append('title', title.trim());
        formData.append('description', description.trim());
        formData.append('source_url', window.location.href);
        formData.append('_gotcha', '');

        for (const att of attachments) {
          formData.append('attachments', att.file, att.file.name);
        }

        const res = await fetch(webhookUrl, {
          method: 'POST',
          body: formData,
        });

        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          message?: string;
          submission_id?: string;
          attachments_count?: number;
        } | null;

        if (!res.ok || data?.success === false) {
          throw new Error(data?.message || `Server responded with ${res.status}`);
        }

        const attNote =
          attachments.length > 0 ? ` with ${attachments.length} file(s)` : '';
        handleResetFeedback();
        setFormSuccessMsg(
          `Sent directly to ${APP_NAME} Inbox${attNote}!`
        );
      } catch (err) {
        setFormError(
          err instanceof Error
            ? `Could not send to webhook: ${err.message}. You can retry or use GitHub Issue.`
            : 'Could not send to webhook. You can retry or use GitHub Issue.'
        );
      } finally {
        setFormSubmitting(false);
      }
      return;
    }

    const prefix = feedbackKind === 'bug' ? '[Bug]' : '[Idea]';
    const subject = encodeURIComponent(`${prefix} ${APP_NAME}: ${title.trim()}`);
    const body = encodeURIComponent(buildReportBody());
    window.location.href = `mailto:${CONTACT_INFO.email}?subject=${subject}&body=${body}`;
    setFormSuccessMsg(
      `Draft opened in your email client${
        attachments.length > 0 ? ' — remember to attach your selected file(s).' : '.'
      }`
    );
  };

  const handleOpenGithubIssue = () => {
    const prefix = feedbackKind === 'bug' ? '[Bug]' : '[Idea]';
    const issueTitle = encodeURIComponent(`${prefix} ${title.trim() || 'New feedback'}`);
    const issueBody = encodeURIComponent(buildReportBody());
    const label = feedbackKind === 'bug' ? 'bug' : 'enhancement';
    window.open(
      `${CONTACT_INFO.repoIssuesUrl}?title=${issueTitle}&body=${issueBody}&labels=${label}`,
      '_blank',
      'noopener,noreferrer'
    );
  };

  const handleResetFeedback = () => {
    for (const item of attachments) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setName('');
    setEmail('');
    setTitle('');
    setDescription('');
    setAttachments([]);
    setFormError(null);
    setFormSuccessMsg(null);
  };

  const handleToggleCurrency = () => {
    const nextCurrency: DonationCurrency = currency === 'USD' ? 'BDT' : 'USD';
    const nextPresets =
      nextCurrency === 'USD' ? CONTACT_INFO.donationPresetsUsd : CONTACT_INFO.donationPresetsBdt;

    if (customAmount.trim() !== '') {
      const parsed = Number.parseFloat(customAmount);
      if (Number.isFinite(parsed) && parsed > 0) {
        const converted =
          nextCurrency === 'BDT'
            ? Math.round(parsed * usdToBdtRate)
            : Math.max(1, Math.round((parsed / usdToBdtRate) * 100) / 100);
        setCustomAmount(String(converted));
        setSelectedPreset(null);
      }
    } else if (selectedPreset !== null) {
      const oldPresets =
        currency === 'USD' ? CONTACT_INFO.donationPresetsUsd : CONTACT_INFO.donationPresetsBdt;
      const idx = (oldPresets as readonly number[]).indexOf(selectedPreset);
      setSelectedPreset(nextPresets[idx >= 0 ? idx : 2]);
    }

    setCurrency(nextCurrency);
    setDonationError(null);
  };

  const handleProceedToPay = () => {
    setDonationError(null);
    setDonorError(null);
    if (!activeDonationAmount || activeDonationAmount <= 0) {
      setDonationError('Please select or enter a donation amount.');
      return;
    }
    if (isMobileViewport && mobileDonateView === 'amount') {
      setMobileDonateView('details');
      return;
    }
    if (donorEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(donorEmail.trim())) {
      setDonorError('Please enter a valid email address or leave it blank.');
      return;
    }
    setGateway('supportkori');
    setPaypalStatus('loading');
    setDonationStep('pay');
  };

  const openCenteredPopup = (url: string, winName: string) => {
    const w = 520;
    const h = 740;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    window.open(
      url,
      winName,
      `popup=yes,width=${w},height=${h},left=${left},top=${top},noopener,noreferrer`
    );
  };

  const handleOpenSupportKoriPopup = () => {
    setSupportKoriOpened(true);
    openCenteredPopup(CONTACT_INFO.donationUrl, 'supportkoriPay');
  };

  const stepIndex = donationStep === 'amount' ? 1 : 2;

  return (
    <motion.main
      className="contact-page"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8 }}
      transition={SPRING_GENTLE}
      aria-label="Contact, Feedback and Support"
    >
      {/* Mobile/Tablet section switcher to keep the page strictly static (no scroll) */}
      <div className="contact-mobile-tabs">
        <SegmentedControl<MobileSection>
          layoutId="contact-mobile-section"
          value={mobileSection}
          onChange={setMobileSection}
          options={[
            { id: 'contact', label: 'Contact' },
            { id: 'feedback', label: 'Bug / Idea' },
            {
              id: 'donate',
              label: (
                <>
                  <Coffee size={12} strokeWidth={2.2} />
                  Donate
                </>
              ),
              className: 'contact-mobile-donate-tab',
            },
          ]}
        />
      </div>

      <div className="contact-grid">
        {/* Column 1: Direct Contact Information */}
        <section
          className={`panel contact-card ${mobileSection === 'contact' ? 'mobile-active' : ''}`}
          aria-label="Contact details"
        >
          <div className="panel-header">
            <span className="panel-title">Contact</span>
            <span className="contact-status-pill">Direct</span>
          </div>

          <div className="contact-card-body">
            <div className="contact-brand-hero">
              <div className="contact-brand-mark">
                <img src="/favicon.svg" alt={APP_NAME} width={32} height={32} />
              </div>
              <div>
                <h1 className="contact-heading">Get in touch</h1>
                <p className="contact-subtext">
                  Questions, collaborations, or night-sky stacking feedback? Reach out directly.
                </p>
              </div>
            </div>

            <div className="contact-links-list">
              <div className="contact-item">
                <a href={CONTACT_INFO.phoneHref} className="contact-item-main">
                  <span className="contact-item-icon">
                    <Phone size={16} strokeWidth={1.7} />
                  </span>
                  <span className="contact-item-text">
                    <span className="contact-item-label">Phone</span>
                    <span className="contact-item-value">{CONTACT_INFO.phoneDisplay}</span>
                  </span>
                </a>
                <button
                  type="button"
                  className="btn btn-icon contact-copy-btn"
                  title="Copy phone number"
                  onClick={() => handleCopy('phone', CONTACT_INFO.phoneDisplay)}
                >
                  {copiedKey === 'phone' ? (
                    <Check size={14} strokeWidth={2} style={{ color: 'var(--success)' }} />
                  ) : (
                    <Copy size={14} strokeWidth={1.6} />
                  )}
                </button>
              </div>

              <div className="contact-item">
                <a href={`mailto:${CONTACT_INFO.email}`} className="contact-item-main">
                  <span className="contact-item-icon">
                    <Mail size={16} strokeWidth={1.7} />
                  </span>
                  <span className="contact-item-text">
                    <span className="contact-item-label">Email</span>
                    <span className="contact-item-value">{CONTACT_INFO.email}</span>
                  </span>
                </a>
                <button
                  type="button"
                  className="btn btn-icon contact-copy-btn"
                  title="Copy email address"
                  onClick={() => handleCopy('email', CONTACT_INFO.email)}
                >
                  {copiedKey === 'email' ? (
                    <Check size={14} strokeWidth={2} style={{ color: 'var(--success)' }} />
                  ) : (
                    <Copy size={14} strokeWidth={1.6} />
                  )}
                </button>
              </div>

              <div className="contact-item">
                <a
                  href={CONTACT_INFO.githubUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="contact-item-main"
                >
                  <span className="contact-item-icon">
                    <GithubMark size={16} />
                  </span>
                  <span className="contact-item-text">
                    <span className="contact-item-label">GitHub</span>
                    <span className="contact-item-value">
                      {CONTACT_INFO.githubHandle}
                      <ExternalLink size={11} strokeWidth={1.8} className="contact-ext-icon" />
                    </span>
                  </span>
                </a>
                <button
                  type="button"
                  className="btn btn-icon contact-copy-btn"
                  title="Copy GitHub URL"
                  onClick={() => handleCopy('github', CONTACT_INFO.githubUrl)}
                >
                  {copiedKey === 'github' ? (
                    <Check size={14} strokeWidth={2} style={{ color: 'var(--success)' }} />
                  ) : (
                    <Copy size={14} strokeWidth={1.6} />
                  )}
                </button>
              </div>

              <button
                type="button"
                className="contact-mobile-donate-cta"
                onClick={() => setMobileSection('donate')}
              >
                <span className="contact-mobile-donate-cta-left">
                  <span className="contact-mobile-donate-icon">
                    <Coffee size={16} strokeWidth={2.2} />
                  </span>
                  <span className="contact-item-text">
                    <span className="contact-mobile-donate-label">Support {APP_NAME}</span>
                    <span className="contact-mobile-donate-value">Donate</span>
                  </span>
                </span>
                <span className="contact-mobile-donate-arrow" aria-hidden="true">
                  <ArrowRight size={15} strokeWidth={2.2} />
                </span>
              </button>
            </div>

            <div className="contact-info-footer">
              <div className="contact-meta-pill">
                <span className="contact-meta-dot" />
                <span>100% Local Processing · No Uploads</span>
              </div>
              <p className="contact-credit">
                {APP_NAME} — Built for astrophotographers by Nakib Ifsan.
              </p>
            </div>
          </div>
        </section>

        {/* Column 2: Report a Bug / Share an Idea */}
        <section
          className={`panel contact-card contact-feedback-card ${
            mobileSection === 'feedback' ? 'mobile-active' : ''
          }`}
          aria-label="Report a bug or share an idea"
        >
          <div className="panel-header">
            <span className="panel-title">Report Bug or Share Idea</span>
            <div style={{ width: 176 }}>
              <SegmentedControl<FeedbackKind>
                layoutId="contact-feedback-kind"
                value={feedbackKind}
                onChange={(val) => {
                  setFeedbackKind(val);
                  setFormSuccessMsg(null);
                }}
                options={[
                  {
                    id: 'bug',
                    label: (
                      <>
                        <Bug size={12} strokeWidth={1.8} />
                        Bug
                      </>
                    ),
                  },
                  {
                    id: 'idea',
                    label: (
                      <>
                        <Lightbulb size={12} strokeWidth={1.8} />
                        Idea
                      </>
                    ),
                  },
                ]}
              />
            </div>
          </div>

          <form className="contact-form" onSubmit={handleFeedbackSubmit} noValidate>
            <div className="contact-form-row">
              <label className="contact-field">
                <span className="contact-field-label">Name</span>
                <input
                  type="text"
                  className="contact-input"
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>

              <label className="contact-field">
                <span className="contact-field-label">Email</span>
                <input
                  type="email"
                  className="contact-input"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
            </div>

            <label className="contact-field">
              <span className="contact-field-label">Title *</span>
              <input
                type="text"
                className="contact-input"
                placeholder={
                  feedbackKind === 'bug'
                    ? 'e.g. Alignment fails on 16-bit Sony ARW frames'
                    : 'e.g. Add comet stacking mode or star trails'
                }
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (formError) setFormError(null);
                }}
                required
              />
            </label>

            <label className="contact-field contact-field-grow">
              <span className="contact-field-label">Description *</span>
              <textarea
                className="contact-textarea"
                placeholder={
                  feedbackKind === 'bug'
                    ? 'What happened? Include your browser, device, frame count, and steps to reproduce…'
                    : 'Tell us about the feature you would love to see in Pegasi…'
                }
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (formError) setFormError(null);
                }}
                required
              />
            </label>

            {/* Screenshot / File Drop Upload */}
            <div className="contact-field">
              <span className="contact-field-label">
                Screenshot / File Upload{' '}
                <span className="contact-field-hint">(optional, up to 4 files)</span>
              </span>

              <div
                className={`contact-dropzone ${isDragging ? 'dragging' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,image/gif,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.zip"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <Upload size={16} strokeWidth={1.7} className="contact-drop-icon" />
                <div className="contact-drop-copy">
                  <span className="contact-drop-primary">Drop screenshots or files here</span>
                  <span className="contact-drop-secondary">
                    or click to browse · PNG, JPG, TIFF, logs
                  </span>
                </div>
              </div>

              {attachments.length > 0 && (
                <div className="contact-file-chips">
                  {attachments.map((att) => (
                    <div key={att.id} className="contact-file-chip">
                      {att.previewUrl ? (
                        <img
                          src={att.previewUrl}
                          alt={att.file.name}
                          className="contact-file-thumb"
                        />
                      ) : (
                        <FileText size={13} strokeWidth={1.7} />
                      )}
                      <span className="contact-file-name" title={att.file.name}>
                        {att.file.name}
                      </span>
                      <span className="contact-file-size">{formatBytes(att.file.size)}</span>
                      <button
                        type="button"
                        className="contact-file-remove"
                        aria-label={`Remove ${att.file.name}`}
                        onClick={() => removeAttachment(att.id)}
                      >
                        <X size={12} strokeWidth={2} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {formError && (
              <div className="contact-inline-error" role="alert">
                {formError}
              </div>
            )}

            {formSuccessMsg && (
              <div className="contact-inline-success" role="status">
                <span>{formSuccessMsg}</span>
                <button
                  type="button"
                  className="contact-inline-link"
                  onClick={() => setFormSuccessMsg(null)}
                >
                  Dismiss
                </button>
              </div>
            )}

            <div className="contact-form-actions">
              <button
                type="submit"
                disabled={formSubmitting}
                className="btn btn-primary contact-submit-btn"
              >
                <Send size={14} strokeWidth={1.8} />
                {formSubmitting
                  ? 'Sending…'
                  : feedbackKind === 'bug'
                    ? 'Send Bug Report'
                    : 'Submit Idea'}
              </button>
              <button
                type="button"
                className="btn contact-gh-btn"
                title="Open directly as a GitHub Issue"
                onClick={handleOpenGithubIssue}
              >
                <GithubMark size={14} />
                <span>GitHub Issue</span>
              </button>
            </div>
          </form>
        </section>

        {/* Column 3: Full-Area 2-Step Donation Card */}
        <section
          className={`panel contact-card donate-card ${
            mobileSection === 'donate' ? 'mobile-active' : ''
          }`}
          aria-label="Donate to support Pegasi"
        >
          <div className="panel-header">
            <span className="panel-title">Donate</span>
            <div className="donate-stepper-pills" aria-label={`Step ${stepIndex} of 2`}>
              {[
                { idx: 1, key: 'amount' as const, label: 'Amount & Details' },
                { idx: 2, key: 'pay' as const, label: 'Pay' },
              ].map((s) => (
                <button
                  key={s.key}
                  type="button"
                  disabled={s.idx > stepIndex}
                  className={`donate-step-dot ${
                    stepIndex === s.idx ? 'active' : stepIndex > s.idx ? 'done' : ''
                  }`}
                  onClick={() => {
                    if (s.idx < stepIndex) setDonationStep(s.key);
                  }}
                >
                  <span>{s.idx}</span>
                  <span>{s.label}</span>
                </button>
              ))}
            </div>
          </div>

          <AnimatePresence mode="wait" initial={false}>
            {donationStep === 'amount' && (
              <motion.div
                key="donate-step-amount"
                className="donate-stage"
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -10 }}
                transition={SPRING_SNAPPY}
              >
                <div className="donate-stage-content">
                  {(!isMobileViewport || mobileDonateView === 'amount') && (
                    <motion.div
                      key="donate-amount-block"
                      className="donate-amount-block"
                      initial={isMobileViewport ? { opacity: 0, y: -8 } : false}
                      animate={{ opacity: 1, y: 0 }}
                      transition={SPRING_SNAPPY}
                    >
                      <div className="donate-hero-block">
                        <h2 className="donate-title">Support {APP_NAME}. Watch it grow.</h2>
                        <p className="donate-subtitle">
                          {APP_NAME} is free, private, and runs 100% on your device. Every
                          contribution funds faster stacking, RAW support, and open astrophotography
                          tools.
                        </p>
                      </div>

                      {/* Frequency + USD/BDT Converter row */}
                      <div className="donate-controls-row">
                        <div
                          className="donate-freq-pill"
                          role="tablist"
                          aria-label="Donation frequency"
                        >
                          {(['once', 'monthly'] as const).map((freq) => {
                            const active = donationFreq === freq;
                            return (
                              <button
                                key={freq}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                className={`donate-freq-btn ${active ? 'active' : ''}`}
                                onClick={() => setDonationFreq(freq)}
                              >
                                {active && (
                                  <motion.span
                                    layoutId="donate-freq-indicator"
                                    className="donate-freq-indicator"
                                    transition={SPRING_SNAPPY}
                                  />
                                )}
                                <span className="donate-freq-label">
                                  {freq === 'once' ? 'Give once' : 'Give monthly'}
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        <button
                          type="button"
                          className="donate-currency-toggle"
                          title={`Switch between BDT (৳) and USD ($) · 1 USD ≈ ৳${usdToBdtRate}`}
                          onClick={handleToggleCurrency}
                        >
                          <ArrowLeftRight size={13} strokeWidth={2} />
                          <span>{currency === 'BDT' ? '৳ BDT' : '$ USD'}</span>
                        </button>
                      </div>

                      {/* Live Total Display Banner */}
                      <div className="donate-live-banner">
                        <div className="donate-live-left">
                          <span className="donate-live-label">Your generous support</span>
                          <span className="donate-live-value">
                            {activeDonationAmount > 0
                              ? formatMoney(activeDonationAmount, currency)
                              : currency === 'BDT'
                                ? '৳0'
                                : '$0'}
                          </span>
                        </div>
                        {activeDonationAmount > 0 && (
                          <div className="donate-live-right">
                            <span className="donate-converted-pill">
                              ≈{' '}
                              {currency === 'BDT'
                                ? formatMoney(amountInUsd, 'USD')
                                : formatMoney(amountInBdt, 'BDT')}
                            </span>
                            <span className="donate-coffee-hint">
                              {supportKoriCoffees}× ৳100 on SupportKori
                            </span>
                          </div>
                        )}
                      </div>

                      {/* 3x2 preset amount grid */}
                      <div className="donate-amounts-grid">
                        {activePresets.map((amount) => {
                          const isSelected = selectedPreset === amount && customAmount.trim() === '';
                          return (
                            <button
                              key={amount}
                              type="button"
                              className={`donate-amount-tile ${isSelected ? 'selected' : ''}`}
                              onClick={() => {
                                setSelectedPreset(amount);
                                setCustomAmount('');
                                setDonationError(null);
                                if (isMobileViewport) {
                                  setMobileDonateView('details');
                                }
                              }}
                            >
                              {formatMoney(amount, currency)}
                            </button>
                          );
                        })}
                      </div>

                      {/* Custom amount input */}
                      <label className="donate-custom-wrap">
                        <span className="donate-currency">{currency === 'BDT' ? '৳' : '$'}</span>
                        <input
                          type="number"
                          min="1"
                          step="any"
                          inputMode="decimal"
                          className="donate-custom-input"
                          placeholder={`Enter custom amount in ${currency}`}
                          aria-label={`Other donation amount in ${currency}`}
                          value={customAmount}
                          onChange={(e) => {
                            setCustomAmount(e.target.value);
                            if (e.target.value.trim() !== '') {
                              setSelectedPreset(null);
                            }
                            if (donationError) setDonationError(null);
                          }}
                        />
                        <span className="donate-custom-code">{currency}</span>
                      </label>
                    </motion.div>
                  )}

                  {/* Optional Supporter Details: always visible on desktop, revealed smoothly on mobile */}
                  {(!isMobileViewport || mobileDonateView === 'details') && (
                    <motion.div
                      key="donate-details-block"
                      className="donate-inline-details"
                      initial={isMobileViewport ? { opacity: 0, y: 10 } : false}
                      animate={{ opacity: 1, y: 0 }}
                      transition={SPRING_SNAPPY}
                    >
                      {isMobileViewport && (
                        <div className="donate-step-top" style={{ marginBottom: 4 }}>
                          <button
                            type="button"
                            className="donate-back-btn"
                            onClick={() => setMobileDonateView('amount')}
                          >
                            <ArrowLeft size={13} strokeWidth={2} />
                            <span>Change amount</span>
                          </button>
                          <span className="donate-converted-pill">
                            {formatMoney(activeDonationAmount, currency)} ·{' '}
                            {donationFreq === 'monthly' ? 'Monthly' : 'One-time'}
                          </span>
                        </div>
                      )}

                      <div className="donate-inline-details-head">
                        <span className="contact-field-label">
                          Your details <span className="contact-field-hint">(optional)</span>
                        </span>
                        <span className="donate-rate-chip">1 USD ≈ ৳{usdToBdtRate}</span>
                      </div>

                      <div className="contact-form-row">
                        <input
                          type="text"
                          className="contact-input donate-compact-input"
                          placeholder="Name or @handle"
                          aria-label="Donor name or handle (optional)"
                          value={donorName}
                          onChange={(e) => setDonorName(e.target.value)}
                        />
                        <input
                          type="email"
                          className="contact-input donate-compact-input"
                          placeholder="Email (optional)"
                          aria-label="Donor email (optional)"
                          value={donorEmail}
                          onChange={(e) => {
                            setDonorEmail(e.target.value);
                            if (donorError) setDonorError(null);
                          }}
                        />
                      </div>

                      <textarea
                        className="contact-textarea donate-inline-textarea"
                        placeholder="Short message — Say something nice about Pegasi (optional)"
                        aria-label="Short message (optional)"
                        value={donorNote}
                        onChange={(e) => setDonorNote(e.target.value)}
                      />
                    </motion.div>
                  )}

                  {(donationError || donorError) && (
                    <div className="contact-inline-error" role="alert">
                      {donationError || donorError}
                    </div>
                  )}
                </div>

                <div className="donate-stage-footer">
                  <button
                    type="button"
                    className="donate-cta-btn donate-cta-full"
                    onClick={handleProceedToPay}
                  >
                    <span>
                      {isMobileViewport && mobileDonateView === 'amount'
                        ? `Continue with ${
                            activeDonationAmount > 0
                              ? formatMoney(activeDonationAmount, currency)
                              : 'amount'
                          }`
                        : `Donate ${
                            activeDonationAmount > 0
                              ? formatMoney(activeDonationAmount, currency)
                              : 'now'
                          }`}
                    </span>
                    <span className="donate-cta-arrow" aria-hidden="true">
                      <ArrowRight size={15} strokeWidth={2.2} />
                    </span>
                  </button>
                  <div className="donate-supported-logos" aria-label="Supported payment providers">
                    <span className="donate-logo-sk" title="SupportKori (bKash, Nagad, Cards)">
                      <span className="donate-sk-icon">
                        <Coffee size={11} strokeWidth={2.3} />
                      </span>
                      <span>SupportKori</span>
                    </span>
                    <span className="donate-logo-sep">·</span>
                    <img
                      src="https://www.paypalobjects.com/paypal-ui/logos/svg/paypal-wordmark-color.svg"
                      alt="PayPal"
                      className="donate-logo-paypal"
                    />
                    <span className="donate-logo-sep">·</span>
                    <img
                      src="https://www.paypalobjects.com/images/Debit_Credit_APM.svg"
                      alt="Cards"
                      className="donate-logo-cards"
                    />
                  </div>
                </div>
              </motion.div>
            )}

            {donationStep === 'pay' && (
              <motion.div
                key="donate-step-pay"
                className="donate-stage"
                initial={{ opacity: 0, x: 14 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 14 }}
                transition={SPRING_SNAPPY}
              >
                <div className="donate-stage-content">
                  <div className="donate-step-top">
                    <button
                      type="button"
                      className="donate-back-btn"
                      onClick={() => setDonationStep('amount')}
                    >
                      <ArrowLeft size={13} strokeWidth={2} />
                      <span>Amount &amp; Details</span>
                    </button>
                    <button
                      type="button"
                      className="donate-currency-toggle donate-currency-mini"
                      title="Switch USD / BDT"
                      onClick={handleToggleCurrency}
                    >
                      <ArrowLeftRight size={11} strokeWidth={2} />
                      <span>
                        {formatMoney(activeDonationAmount, currency)} ·{' '}
                        {currency === 'BDT'
                          ? formatMoney(amountInUsd, 'USD')
                          : formatMoney(amountInBdt, 'BDT')}
                      </span>
                    </button>
                  </div>

                  <SegmentedControl<PaymentGateway>
                    layoutId="donate-payment-gateway"
                    value={gateway}
                    onChange={(next) => {
                      setGateway(next);
                      if (next === 'paypal') setPaypalStatus('loading');
                    }}
                    options={[
                      {
                        id: 'supportkori',
                        label: (
                          <>
                            <Coffee size={12} strokeWidth={1.9} />
                            SupportKori
                          </>
                        ),
                      },
                      {
                        id: 'paypal',
                        label: (
                          <>
                            <CreditCard size={12} strokeWidth={1.9} />
                            PayPal
                          </>
                        ),
                      },
                    ]}
                  />

                  {gateway === 'supportkori' ? (
                    <div className="donate-pay-body">
                      <div className="donate-live-banner">
                        <div className="donate-live-left">
                          <span className="donate-live-label">Total via SupportKori</span>
                          <span className="donate-live-value">
                            {formatMoney(amountInBdt, 'BDT')}
                          </span>
                        </div>
                        <div className="donate-live-right">
                          <span className="donate-converted-pill">
                            ≈ {formatMoney(amountInUsd, 'USD')}
                          </span>
                          <span className="donate-coffee-hint">
                            {supportKoriCoffees}× ৳100 coffees
                          </span>
                        </div>
                      </div>

                      <div className="donate-method-summary">
                        <div className="donate-method-row">
                          <span className="donate-method-key">Supporter</span>
                          <span className="donate-method-val">
                            {donorName.trim() || 'Anonymous'}
                          </span>
                        </div>
                        {donorEmail.trim() && (
                          <div className="donate-method-row">
                            <span className="donate-method-key">Email</span>
                            <span className="donate-method-val">{donorEmail.trim()}</span>
                          </div>
                        )}
                        <div className="donate-method-row">
                          <span className="donate-method-key">Methods</span>
                          <span className="donate-method-val">bKash · Nagad · Cards (SSLCommerz)</span>
                        </div>
                        <div className="donate-method-row">
                          <span className="donate-method-key">Recipient</span>
                          <span className="donate-method-val">supportkori.com/nakibifsan</span>
                        </div>
                      </div>

                      <div className="donate-steps-guide">
                        <span className="donate-guide-title">
                          {supportKoriOpened
                            ? 'SupportKori checkout opened in popup'
                            : 'How it works'}
                        </span>
                        <ol className="donate-guide-list">
                          <li>
                            Click <strong>Pay {formatMoney(amountInBdt, 'BDT')} with SupportKori</strong>{' '}
                            below to open the secure checkout popup.
                          </li>
                          <li>
                            Pick <strong>{supportKoriCoffees}×</strong> coffee (৳100 each) and pay via
                            bKash, Nagad, or Card.
                          </li>
                        </ol>
                        {(donorName.trim() || donorEmail.trim() || donorNote.trim()) && (
                          <div className="donate-quick-copy-row">
                            <span className="sk-helper-label">Copy:</span>
                            {donorName.trim() && (
                              <button
                                type="button"
                                className="sk-helper-chip"
                                onClick={() => handleCopy('sk-name', donorName.trim())}
                              >
                                {copiedKey === 'sk-name' ? <Check size={11} /> : <Copy size={11} />}
                                <span>{donorName.trim()}</span>
                              </button>
                            )}
                            {donorEmail.trim() && (
                              <button
                                type="button"
                                className="sk-helper-chip"
                                onClick={() => handleCopy('sk-email', donorEmail.trim())}
                              >
                                {copiedKey === 'sk-email' ? <Check size={11} /> : <Copy size={11} />}
                                <span>{donorEmail.trim()}</span>
                              </button>
                            )}
                            {donorNote.trim() && (
                              <button
                                type="button"
                                className="sk-helper-chip"
                                onClick={() => handleCopy('sk-note', donorNote.trim())}
                              >
                                {copiedKey === 'sk-note' ? <Check size={11} /> : <Copy size={11} />}
                                <span>Note</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="donate-pay-body donate-paypal-body">
                      <div className="donate-paypal-top-summary">
                        <div className="donate-paypal-amount-chip">
                          <span className="donate-paypal-usd">
                            {formatMoney(amountInUsd, 'USD')} USD
                          </span>
                          <span className="donate-paypal-qty-note">
                            {CONTACT_INFO.paypalRestClientId
                              ? 'Exact amount applied automatically'
                              : `Enter ${cleanUsdValue} in the PayPal amount field below`}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-icon contact-copy-btn"
                          title="Copy USD amount"
                          onClick={() => handleCopy('pp-usd', cleanUsdValue)}
                        >
                          {copiedKey === 'pp-usd' ? (
                            <Check size={13} style={{ color: 'var(--success)' }} />
                          ) : (
                            <Copy size={13} />
                          )}
                        </button>
                      </div>

                      {paypalStatus === 'paid' ? (
                        <div className="donate-paid-box">
                          <Check size={22} strokeWidth={2.2} style={{ color: 'var(--success)' }} />
                          <strong>Thank you for supporting {APP_NAME}!</strong>
                          <span>Your PayPal donation of {formatMoney(amountInUsd, 'USD')} is complete.</span>
                        </div>
                      ) : (
                        <div className="donate-paypal-inline-stage">
                          {paypalStatus === 'loading' && (
                            <div className="donate-paypal-loading">Loading inline PayPal…</div>
                          )}
                          <div id={paypalMountId} className="donate-paypal-mount" />
                          {paypalStatus === 'error' && (
                            <form
                              action={paypalActionUrl}
                              method="post"
                              target="_blank"
                              className="donate-paypal-fallback-form"
                            >
                              <button type="submit" className="donate-cta-btn donate-cta-full">
                                <span>Pay {formatMoney(amountInUsd, 'USD')} with PayPal</span>
                                <span className="donate-cta-arrow" aria-hidden="true">
                                  <ArrowRight size={15} strokeWidth={2.2} />
                                </span>
                              </button>
                            </form>
                          )}
                        </div>
                      )}

                      <a
                        href={paypalActionUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn donate-secondary-pay-btn"
                        style={{ textDecoration: 'none' }}
                      >
                        <span>Open PayPal Checkout Link</span>
                        <ExternalLink size={12} strokeWidth={1.8} />
                      </a>
                    </div>
                  )}
                </div>

                <div className="donate-stage-footer">
                  {gateway === 'supportkori' && (
                    <button
                      type="button"
                      className="donate-cta-btn donate-cta-full"
                      onClick={handleOpenSupportKoriPopup}
                    >
                      <span>Pay {formatMoney(amountInBdt, 'BDT')} with SupportKori</span>
                      <span className="donate-cta-arrow" aria-hidden="true">
                        <ArrowRight size={15} strokeWidth={2.2} />
                      </span>
                    </button>
                  )}

                  <div className="donate-secure-footer">
                    <Lock size={11} strokeWidth={2} />
                    <span>256-bit encrypted checkout · 100% goes to {APP_NAME}</span>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>
      </div>
    </motion.main>
  );
};
