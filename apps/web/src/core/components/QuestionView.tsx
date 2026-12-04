import QuestionPrompt from './QuestionPrompt';
import type { ViewComponentProps } from '../lib/views';

/** 表单视图：复用现有 QuestionPrompt，交互回调由调用方通过 question 上下文提供。 */
export default function QuestionView({ question }: ViewComponentProps) {
  if (!question) return null;
  return (
    <QuestionPrompt
      form={question.form}
      count={question.count}
      pending={question.pending}
      onReply={question.onReply}
      onCancel={question.onCancel}
    />
  );
}
