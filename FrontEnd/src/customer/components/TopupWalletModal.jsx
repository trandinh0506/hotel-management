import { useEffect, useMemo, useState } from 'react';
import { Check, Clock, Copy, Landmark, Loader2, RefreshCw } from 'lucide-react';
import Modal from './Modal.jsx';
import VietQrCard from './VietQrCard.jsx';
import { FormAlert, TextField } from './FormControls.jsx';
import { useSettings } from '../../shared/contexts/SettingsContext.jsx';
import { useToast } from '../../shared/contexts/ToastContext.jsx';
import walletService, {
  MAX_WALLET_BALANCE,
  MIN_REAL_DEPOSIT_AMOUNT,
  buildDemoSepayCommand,
} from '../../shared/services/walletService.js';
import { formatCurrency, formatDateTime, parseMoney } from '../../shared/utils/formatters.js';

function useCountdown(expiresAt) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  if (!expiresAt) return { expired: false, label: '00:00' };
  const diff = Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000));
  const mins = String(Math.floor(diff / 60)).padStart(2, '0');
  const secs = String(diff % 60).padStart(2, '0');
  return { expired: diff <= 0, label: `${mins}:${secs}` };
}

export default function TopupWalletModal({ open, wallet, onClose, onSuccess }) {
  const toast = useToast();
  const { hotel } = useSettings();
  const multiplier = Math.max(1, Number(hotel?.depositMultiplier) || 1);
  const minWalletAmount = MIN_REAL_DEPOSIT_AMOUNT * multiplier;
  const currentTotal = parseMoney(wallet?.availableBalance || 0) + parseMoney(wallet?.heldBalance || 0);
  const maxWalletAdd = Math.max(0, Math.floor(MAX_WALLET_BALANCE - currentTotal));

  const [loadingIntent, setLoadingIntent] = useState(true);
  const [intent, setIntent] = useState(null);
  const [amountInput, setAmountInput] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [checking, setChecking] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');

  const timer = useCountdown(intent?.expiresAt);

  const presets = useMemo(() => {
    const raw = [1, 2.5, 5, 10]
      .map((k) => Math.round(minWalletAmount * k))
      .filter((v) => v >= minWalletAmount && v <= maxWalletAdd);
    return [...new Set(raw)];
  }, [minWalletAmount, maxWalletAdd]);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoadingIntent(true);
    setFormError('');
    setAmountInput(String(minWalletAmount));

    walletService
      .getActiveTopupIntent()
      .then((existing) => {
        if (alive) setIntent(existing || null);
      })
      .catch(() => {
        if (alive) setIntent(null);
      })
      .finally(() => {
        if (alive) setLoadingIntent(false);
      });

    return () => {
      alive = false;
    };
  }, [open, minWalletAmount]);

  if (!open) return null;

  const parsedAmount = parseMoney(amountInput);
  const estimatedTransfer = parsedAmount > 0 ? Math.max(MIN_REAL_DEPOSIT_AMOUNT, Math.ceil(parsedAmount / multiplier)) : 0;
  const busy = submitting || cancelling || checking;

  const copyText = async (text, key) => {
    try {
      await navigator.clipboard.writeText(String(text || ''));
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1800);
    } catch {
      /* ignore */
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setFormError('');
    if (!Number.isFinite(parsedAmount) || parsedAmount < minWalletAmount) {
      setFormError(`Số tiền nạp tối thiểu là ${formatCurrency(minWalletAmount)} (tương ứng chuyển thực tối thiểu ${formatCurrency(MIN_REAL_DEPOSIT_AMOUNT)}).`);
      return;
    }
    if (parsedAmount > MAX_WALLET_BALANCE) {
      setFormError(`Số tiền nạp vượt quá giới hạn tối đa của hệ thống (${formatCurrency(MAX_WALLET_BALANCE)}).`);
      return;
    }
    setSubmitting(true);
    try {
      const res = await walletService.createTopupIntent({ walletAmount: parsedAmount });
      setIntent(res.intent);
    } catch (err) {
      if (err?.status === 409) {
        const existing = await walletService.getActiveTopupIntent().catch(() => null);
        if (existing) {
          setIntent(existing);
          toast.info('Đang hiển thị lệnh nạp tiền đang hoạt động của bạn.');
          return;
        }
      }
      setFormError(err.message || 'Không thể tạo lệnh nạp tiền.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!intent?.id) return;
    setCancelling(true);
    try {
      await walletService.cancelTopupIntent(intent.id);
      setIntent(null);
      toast.success('Đã hủy lệnh nạp cũ. Bạn có thể tạo lệnh nạp mới.');
    } catch (err) {
      toast.error(err.message || 'Không thể hủy lệnh nạp tiền.');
    } finally {
      setCancelling(false);
    }
  };

  const handleCheckStatus = async () => {
    setChecking(true);
    try {
      const active = await walletService.getActiveTopupIntent();
      await onSuccess?.();
      if (!active) {
        toast.success('Đã cập nhật số dư ví! Lệnh nạp đã hoàn tất hoặc hết hạn.');
        setIntent(null);
        onClose();
      } else {
        setIntent(active);
        toast.info('Chưa ghi nhận chuyển khoản mới. Vui lòng thử lại sau ít giây.');
      }
    } catch (err) {
      toast.error(err.message || 'Không thể kiểm tra trạng thái.');
    } finally {
      setChecking(false);
    }
  };

  const demoCmd = intent ? buildDemoSepayCommand(intent) : '';

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title="Nạp tiền vào ví qua SePay"
      size="md"
      footer={
        intent ? (
          <>
            <button type="button" className="c-btn-outline" onClick={handleCancel} disabled={busy}>
              {cancelling && <Loader2 size={15} className="animate-spin" />}
              Hủy lệnh nạp
            </button>
            <button type="button" className="c-btn-primary" onClick={handleCheckStatus} disabled={busy}>
              {checking ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
              Kiểm tra đã nhận tiền
            </button>
          </>
        ) : (
          <>
            <button type="button" className="c-btn-outline" onClick={onClose} disabled={busy}>Đóng</button>
            <button type="submit" form="topup-wallet-form" className="c-btn-primary" disabled={busy || loadingIntent || maxWalletAdd < minWalletAmount}>
              {submitting && <Loader2 size={15} className="animate-spin" />}
              Tạo mã chuyển khoản SePay
            </button>
          </>
        )
      }
    >
      {loadingIntent ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" /> Đang kiểm tra lệnh nạp hiện có…
        </div>
      ) : intent ? (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-amber-900">
            <span className="flex items-center gap-1.5 font-medium">
              <Landmark size={16} className="text-amber-700" />
              Chuyển khoản đúng nội dung để tự động cộng ví
            </span>
            {intent.expiresAt && (
              <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${timer.expired ? 'bg-red-100 text-danger' : 'bg-white text-brand'}`}>
                <Clock size={12} /> {timer.expired ? 'Đã hết hạn' : `Còn ${timer.label}`}
              </span>
            )}
          </div>

          <VietQrCard
            bankCode={intent.bankCode || 'VCB'}
            receivingAccount={intent.receivingAccount || '0000000000'}
            amount={intent.expectedTransferAmount}
            reference={intent.bankReference}
            accountName={intent.accountName || ''}
            className="bg-surface"
          />

          <dl className="divide-y divide-slate-100">
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-muted">Ngân hàng / Số tài khoản</dt>
              <dd className="text-right font-mono font-bold text-brand">
                {intent.bankCode || 'VCB'} · {intent.receivingAccount || '0000000000'}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-muted">Số tiền chuyển thực tế</dt>
              <dd className="text-right">
                <strong className="text-base text-accent">{formatCurrency(intent.expectedTransferAmount)}</strong>
                {intent.depositMultiplier > 1 && (
                  <p className="text-xs text-muted">
                    Hệ số x{intent.depositMultiplier.toLocaleString('vi-VN')} → nhận vào ví{' '}
                    <strong className="text-brand">{formatCurrency(intent.expectedTransferAmount * intent.depositMultiplier)}</strong>
                  </p>
                )}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-muted">Nội dung CK (bắt buộc)</dt>
              <dd className="inline-flex items-center gap-2">
                <strong className="font-mono text-brand">{intent.bankReference}</strong>
                <button
                  type="button"
                  onClick={() => copyText(intent.bankReference, 'ref')}
                  className="rounded border border-slate-200 px-2 py-0.5 text-xs hover:border-accent"
                >
                  {copiedKey === 'ref' ? <Check size={12} className="inline text-success" /> : <Copy size={12} className="inline" />}
                </button>
              </dd>
            </div>
            {intent.expiresAt && (
              <div className="flex justify-between gap-4 py-2">
                <dt className="text-muted">Hết hạn lúc</dt>
                <dd className="text-right font-medium text-ink">{formatDateTime(intent.expiresAt)}</dd>
              </div>
            )}
          </dl>

          <p className="text-xs text-muted">
            Chuyển tối thiểu <strong>{formatCurrency(MIN_REAL_DEPOSIT_AMOUNT)}</strong> trong thời hạn 15 phút; số tiền cộng vào ví = tiền thực nhận × {intent.depositMultiplier.toLocaleString('vi-VN')}.
          </p>

          <div>
            <button
              type="button"
              onClick={() => copyText(demoCmd, 'demo')}
              title={demoCmd}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-brand hover:border-accent hover:text-accent"
            >
              {copiedKey === 'demo' ? <Check size={13} className="text-success" /> : <Copy size={13} />}
              {copiedKey === 'demo' ? 'Đã chép lệnh demo SePay' : 'Copy lệnh demo SePay'}
            </button>
          </div>
        </div>
      ) : (
        <form id="topup-wallet-form" onSubmit={handleCreate} noValidate className="space-y-4">
          {formError && <FormAlert>{formError}</FormAlert>}

          <div className="rounded-2xl bg-surface p-4 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-muted">Số dư ví hiện tại</span>
              <strong className="text-brand">{formatCurrency(wallet?.availableBalance || 0)}</strong>
            </div>
            <div className="mt-1.5 flex items-center justify-between text-xs text-muted">
              <span>Hệ số nạp hiện tại</span>
              <span className="rounded-full bg-accent-soft px-2.5 py-0.5 font-bold text-accent">
                ×{multiplier.toLocaleString('vi-VN')}
              </span>
            </div>
          </div>

          {presets.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Chọn nhanh số tiền muốn nhận</p>
              <div className="grid grid-cols-2 gap-2">
                {presets.map((val) => {
                  const selected = parsedAmount === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => { setAmountInput(String(val)); setFormError(''); }}
                      className={`rounded-xl border px-3 py-2 text-sm font-semibold transition ${
                        selected ? 'border-accent bg-accent-soft text-brand' : 'border-slate-200 bg-white text-ink hover:border-accent'
                      }`}
                    >
                      {formatCurrency(val)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <TextField
            label="Số tiền muốn nạp vào ví (VND)"
            type="number"
            min={minWalletAmount}
            max={MAX_WALLET_BALANCE}
            step={multiplier}
            value={amountInput}
            onChange={(e) => { setAmountInput(e.target.value); setFormError(''); }}
            hint={`Tối thiểu ${formatCurrency(minWalletAmount)} · Tối đa ${formatCurrency(maxWalletAdd)}`}
            required
          />

          {parsedAmount >= minWalletAmount && (
            <div className="rounded-2xl border border-accent/25 bg-accent-soft/50 px-4 py-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Số tiền cần chuyển thực tế</span>
                <strong className="text-lg text-accent">{formatCurrency(estimatedTransfer)}</strong>
              </div>
              <p className="mt-1 text-xs text-muted">
                Chuyển {formatCurrency(estimatedTransfer)} × {multiplier.toLocaleString('vi-VN')} → nhận vào ví{' '}
                <strong className="text-brand">{formatCurrency(Math.min(MAX_WALLET_BALANCE - currentTotal, estimatedTransfer * multiplier))}</strong>.
              </p>
            </div>
          )}
        </form>
      )}
    </Modal>
  );
}
