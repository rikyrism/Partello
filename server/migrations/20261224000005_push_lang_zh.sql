-- Push notifications can also be written in Chinese.
ALTER TABLE push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_lang_check;
ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_lang_check CHECK (lang IN ('en', 'id', 'zh'));
