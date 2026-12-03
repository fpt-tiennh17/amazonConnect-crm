import { EditOutlined, PlusOutlined } from '@ant-design/icons';
import { Permission, type KbArticleDto, type KbArticleInput, type KbArticleSummary, type KbStatus } from '@crm/shared';
import { App, Button, Card, Col, Form, Input, Modal, Popconfirm, Row, Segmented, Select, Space, Table, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { KbArticleModal, KbBody } from '../components/KbPanel';
import { formatDateTime } from '../format';
import { useCan } from '../me';

const STATUS: Record<KbStatus, { color: string; label: string }> = {
  draft: { color: 'default', label: 'Nháp' },
  published: { color: 'green', label: 'Đã xuất bản' },
  archived: { color: 'orange', label: 'Lưu trữ' },
};

function Editor({ article, open, onClose, onSaved }: { article: KbArticleDto | null; open: boolean; onClose: () => void; onSaved: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<KbArticleInput>();
  const [saving, setSaving] = useState(false);
  const body = Form.useWatch('body', form) ?? '';
  useEffect(() => {
    if (!open) return;
    form.setFieldsValue(
      article
        ? { title: article.title, body: article.body, category: article.category, tags: article.tags, status: article.status }
        : { title: '', body: '', category: null, tags: [], status: 'draft' },
    );
  }, [open, article, form]);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      await api(article ? `/kb/${article.id}` : '/kb', { method: article ? 'PUT' : 'POST', body: JSON.stringify(v) });
      message.success('Đã lưu bài viết');
      onSaved();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title={article ? 'Sửa bài viết' : 'Bài viết mới'} width={1000} okText="Lưu" confirmLoading={saving} onOk={() => void save()} onCancel={onClose} forceRender>
      <Form form={form} layout="vertical">
        <Form.Item name="title" label="Tiêu đề" rules={[{ required: true, whitespace: true }]}>
          <Input maxLength={300} />
        </Form.Item>
        <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
          <Form.Item name="category" label="Chủ đề">
            <Input placeholder="Thẻ tín dụng, Tài khoản, Giao hàng..." maxLength={100} />
          </Form.Item>
          <Form.Item name="tags" label="Từ khóa">
            <Select mode="tags" tokenSeparators={[',']} placeholder="khóa thẻ, mất thẻ..." />
          </Form.Item>
          <Form.Item name="status" label="Trạng thái">
            <Select options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }))} />
          </Form.Item>
        </Space>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item
              name="body"
              label="Nội dung"
              extra="Định dạng: # tiêu đề, - gạch đầu dòng, 1. đánh số, **in đậm**, dòng trống để tách đoạn."
              rules={[{ required: true, whitespace: true }]}
            >
              <Input.TextArea rows={18} style={{ fontFamily: 'monospace', fontSize: 13 }} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Typography.Text type="secondary">Xem trước</Typography.Text>
            <div style={{ border: '1px solid #f0f0f0', borderRadius: 6, padding: 12, height: 420, overflowY: 'auto' }}>
              <KbBody text={body} />
            </div>
          </Col>
        </Row>
      </Form>
    </Modal>
  );
}

/** Knowledge base: everyone searches published articles; editors manage them. */
export function KbPage() {
  const can = useCan();
  const editor = can(Permission.KbManage);
  const { message } = App.useApp();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<KbStatus | 'all'>('published');
  const [items, setItems] = useState<KbArticleSummary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<KbArticleDto | 'new' | null>(null);

  const load = useCallback(() => {
    setItems(null);
    const qs = new URLSearchParams({ q, limit: '100' });
    if (editor && status !== 'all') qs.set('status', status);
    api<KbArticleSummary[]>(`/kb?${qs}`)
      .then(setItems)
      .catch((e) => {
        message.error(describeError(e));
        setItems([]);
      });
  }, [q, status, editor, message]);
  useEffect(load, [load]);

  const edit = async (id: string) => {
    try {
      setEditing(await api<KbArticleDto>(`/kb/${id}?edit=1`));
    } catch (e) {
      message.error(describeError(e));
    }
  };

  return (
    <Card
      title="Tri thức (Knowledge base)"
      extra={
        editor && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>
            Bài viết mới
          </Button>
        )
      }
    >
      <Space wrap style={{ marginBottom: 12 }}>
        <Input.Search allowClear placeholder="Tìm theo nội dung, không cần dấu" style={{ width: 360 }} onSearch={setQ} aria-label="Tìm bài viết" />
        {editor && (
          <Segmented
            value={status}
            onChange={(v) => setStatus(v as KbStatus | 'all')}
            options={[
              { value: 'published', label: 'Đã xuất bản' },
              { value: 'draft', label: 'Nháp' },
              { value: 'archived', label: 'Lưu trữ' },
            ]}
          />
        )}
      </Space>
      <Table<KbArticleSummary>
        rowKey="id"
        loading={items === null}
        dataSource={items ?? []}
        pagination={{ pageSize: 25, hideOnSinglePage: true }}
        locale={{ emptyText: q ? 'Không tìm thấy bài phù hợp' : 'Chưa có bài viết' }}
        columns={[
          {
            title: 'Bài viết',
            key: 't',
            render: (_: unknown, a) => (
              <Space direction="vertical" size={0}>
                <a onClick={() => setOpen(a.id)}>
                  <Typography.Text strong>{a.title}</Typography.Text>
                </a>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {a.excerpt}
                </Typography.Text>
              </Space>
            ),
          },
          { title: 'Chủ đề', dataIndex: 'category', width: 150, render: (v: string | null) => (v ? <Tag color="blue">{v}</Tag> : '—') },
          ...(editor ? [{ title: 'Trạng thái', dataIndex: 'status', width: 120, render: (s: KbStatus) => <Tag color={STATUS[s].color}>{STATUS[s].label}</Tag> }] : []),
          { title: 'Lượt xem', dataIndex: 'views', width: 90, align: 'right' as const },
          { title: 'Hữu ích', key: 'h', width: 90, align: 'right' as const, render: (_: unknown, a: KbArticleSummary) => `${a.helpful}/${a.helpful + a.notHelpful}` },
          { title: 'Cập nhật', dataIndex: 'updatedAt', width: 160, render: (v: string) => formatDateTime(v) },
          ...(editor
            ? [
                {
                  title: '',
                  key: 'actions',
                  width: 150,
                  render: (_: unknown, a: KbArticleSummary) => (
                    <Space>
                      <Button size="small" icon={<EditOutlined />} onClick={() => void edit(a.id)}>
                        Sửa
                      </Button>
                      <Popconfirm
                        title="Xóa bài viết?"
                        description="Nên chuyển sang Lưu trữ nếu chỉ muốn ẩn."
                        onConfirm={() =>
                          void api(`/kb/${a.id}`, { method: 'DELETE' })
                            .then(load)
                            .catch((e) => message.error(describeError(e)))
                        }
                      >
                        <Button size="small" danger>
                          Xóa
                        </Button>
                      </Popconfirm>
                    </Space>
                  ),
                },
              ]
            : []),
        ]}
      />
      <KbArticleModal id={open} onClose={() => setOpen(null)} />
      <Editor
        open={editing !== null}
        article={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          load();
        }}
      />
    </Card>
  );
}
