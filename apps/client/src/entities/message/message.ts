export type Content = { kind: 'text'; text: string } | { kind: 'file'; file: File };

export type ChatMessage = Content & {
  id: string;
  accountId: string;
  chatId: string;
  senderId: string;
  createdAt: number;
};
