// テストの既定は、自律操作の公開スイッチをONにする（OFFの挙動は各テストが明示的に確かめる）。
process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS = process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS ?? 'true';
