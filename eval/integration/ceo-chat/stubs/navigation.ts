/* 検証用：ルーター。画面遷移は記録だけする */
export const usePathname = () => (typeof window !== 'undefined' && (window as any).__harnessPath) || '/stage1';
export const useSearchParams = () => new URLSearchParams();
export const useParams = () => ({});
export const useRouter = () => ({
  push: (p: string) => {
    (window as any).__harnessNavigated = [...((window as any).__harnessNavigated ?? []), p];
  },
  replace: () => {},
  back: () => {},
  refresh: () => {},
  prefetch: () => {},
});
export default {};
