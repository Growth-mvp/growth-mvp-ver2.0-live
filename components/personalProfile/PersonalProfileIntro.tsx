'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useUserStore } from '@/store/userStore';
import { fetchPersonalProfile, savePersonalProfile } from '@/lib/personalProfile/client';
import type { PersonalProfileInput } from '@/lib/personalProfile/profile';
import PersonalProfileForm from './PersonalProfileForm';

const SKIP_PATH_PREFIXES = ['/login', '/auth', '/invite'];

const flagKey = (userId: string, companyId: string) => `growth.personalProfile.intro.v1:${userId}:${companyId}`;

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === 'done';
  } catch {
    return true;
  }
}

function writeFlag(key: string) {
  try {
    window.localStorage.setItem(key, 'done');
  } catch {}
}

export default function PersonalProfileIntro() {
  const pathname = usePathname() ?? '';
  const userId = useUserStore((s) => s.user?.id ?? null);
  const companyId = useUserStore((s) => s.companyId);
  const membershipVerified = useUserStore((s) => s.membershipVerified);
  const [open, setOpen] = useState(false);

  const skipPath = SKIP_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  const eligible = !skipPath && membershipVerified && !!userId && !!companyId;

  useEffect(() => {
    if (!eligible || !userId || !companyId) {
      setOpen(false);
      return;
    }
    const key = flagKey(userId, companyId);
    if (readFlag(key)) return;

    let cancelled = false;
    fetchPersonalProfile(companyId)
      .then((profile) => {
        if (cancelled) return;
        if (profile) {
          writeFlag(key);
          return;
        }
        setOpen(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [eligible, userId, companyId]);

  if (!open || !userId || !companyId) return null;

  const close = () => {
    writeFlag(flagKey(userId, companyId));
    setOpen(false);
  };

  const handleSave = async (input: PersonalProfileInput) => {
    await savePersonalProfile(companyId, input);
    close();
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 p-4" role="presentation">
      <div role="dialog" aria-modal="true" aria-labelledby="pp-intro-title" className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl max-h-[90vh] overflow-y-auto">
        <p className="text-[12px] font-semibold text-accent">AI経営コンサルタント</p>
        <h2 id="pp-intro-title" className="mt-2 whitespace-pre-line text-[15px] leading-7 text-zinc-900">
          {'はじめまして。\nこれから、あなたの専属の経営コンサルタントとして、仕事や挑戦を支援します。\nまずは、あなたの立場やお仕事について少し教えていただけますか？'}
        </h2>
        <div className="mt-4 rounded-xl bg-zinc-50 p-3 text-[12px] leading-5 text-zinc-600">
          <p>保存する情報：経営上の立場、役職、主な仕事・役割、コンサルティングスタイル。</p>
          <p>利用目的：相談への回答と提案を、あなたの仕事に合わせるためにだけ使います。</p>
          <p>会社の権限は変わりません。個人的な相談内容は入力・保存しません。</p>
          <p>後からアカウント設定でいつでも変更・消去できます。</p>
        </div>
        <div className="mt-5">
          <PersonalProfileForm
            initial={null}
            submitLabel="コンサルティングを始める"
            onSubmit={handleSave}
            onCancel={close}
            secondaryLabel="後で設定する"
          />
        </div>
      </div>
    </div>
  );
}
