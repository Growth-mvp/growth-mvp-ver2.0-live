'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useUserStore } from '@/store/userStore';
import PersonalProfileForm from '@/components/personalProfile/PersonalProfileForm';
import { fetchPersonalProfile, removePersonalProfile, savePersonalProfile } from '@/lib/personalProfile/client';
import type { PersonalProfile, PersonalProfileInput } from '@/lib/personalProfile/profile';

export default function PersonalProfilePage() {
  const companyId = useUserStore((s) => s.companyId);
  const companyRef = useRef(companyId);
  companyRef.current = companyId;
  const [profile, setProfile] = useState<PersonalProfile | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    setProfile(null);
    setLoaded(false);
    setLoadError('');
    setMessage('');
    setFormKey((k) => k + 1);
    if (!companyId) return;
    let cancelled = false;
    fetchPersonalProfile(companyId)
      .then((value) => {
        if (cancelled) return;
        setProfile(value);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError('個人プロフィールを読み込めませんでした。時間をおいて再度お開きください。');
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  if (!companyId) {
    return (
      <div className="p-6 text-[14px] text-zinc-700">
        所属企業を確認できないため、個人プロフィールは設定できません。
      </div>
    );
  }

  const handleSave = async (input: PersonalProfileInput) => {
    const target = companyId;
    await savePersonalProfile(target, input);
    if (companyRef.current !== target) return;
    setProfile(input);
    setMessage('個人プロフィールを保存しました。');
    setFormKey((k) => k + 1);
  };

  const handleDelete = async () => {
    if (!window.confirm('個人プロフィールを消去します。よろしいですか？')) return;
    const target = companyId;
    try {
      await removePersonalProfile(target);
      if (companyRef.current !== target) return;
      setProfile(null);
      setMessage('個人プロフィールを消去しました。');
      setFormKey((k) => k + 1);
    } catch {
      if (companyRef.current !== target) return;
      setMessage('消去できませんでした。時間をおいて再度お試しください。');
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-6">
      <div className="space-y-2">
        <h1 className="text-[20px] font-semibold text-zinc-900">個人プロフィール</h1>
        <p className="text-[13px] leading-6 text-zinc-600">
          経営上の立場や役割を登録すると、AI経営コンサルタントが、あなたの仕事に合わせて相談に答えます。
          保存するのは以下の項目だけです。個人的な相談内容は保存されません。
        </p>
        <p className="text-[13px] leading-6 text-zinc-600">
          所属部門や担当プロジェクトは、会社の登録情報から自動で読み取ります。ここで権限は変わりません。
        </p>
        <Link href="/account/password" className="text-[13px] text-accent">
          パスワード変更へ
        </Link>
      </div>

      {message && <p className="rounded-lg bg-zinc-100 px-3 py-2 text-[13px] text-zinc-800">{message}</p>}
      {loadError && <p className="text-[13px] text-red-600">{loadError}</p>}

      {loaded && !loadError && (
        <>
          <PersonalProfileForm
            key={`${companyId}:${formKey}`}
            initial={profile}
            submitLabel={profile ? '変更を保存' : '登録する'}
            onSubmit={handleSave}
          />
          {profile && (
            <div className="border-t border-zinc-200 pt-4">
              <button
                type="button"
                onClick={handleDelete}
                className="h-10 rounded-xl border border-red-300 bg-white px-5 text-[14px] font-medium text-red-700"
              >
                個人プロフィールを消去
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
