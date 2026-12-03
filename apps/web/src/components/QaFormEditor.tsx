import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { QaCriterion, QaFormDto, QaFormInput, QaSection } from '@crm/shared';
import { Alert, App, Button, Card, Checkbox, Input, InputNumber, Modal, Select, Space, Switch, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { api, describeError } from '../api';

let seq = 0;
const newId = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

const blank = (): QaFormInput => ({
  name: '',
  description: '',
  active: true,
  sections: [{ id: newId('s'), title: 'Mục 1', criteria: [{ id: newId('c'), label: '', kind: 'yes_no', weight: 10, critical: false }] }],
});

/** Create or edit a scorecard. Past evaluations keep their own copy of the form. */
export function QaFormEditor({
  form,
  open,
  onClose,
  onSaved,
}: {
  form: QaFormDto | null;
  open: boolean;
  onClose: () => void;
  onSaved: (f: QaFormDto) => void;
}) {
  const { message } = App.useApp();
  const [f, setF] = useState<QaFormInput>(blank());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setF(form ? { name: form.name, description: form.description, active: form.active, sections: form.sections } : blank());
  }, [open, form]);

  const setSection = (i: number, s: QaSection) => setF({ ...f, sections: f.sections.map((x, j) => (j === i ? s : x)) });
  const setCriterion = (si: number, ci: number, patch: Partial<QaCriterion>) => {
    const s = f.sections[si];
    setSection(si, { ...s, criteria: s.criteria.map((c, j) => (j === ci ? { ...c, ...patch } : c)) });
  };

  const totalWeight = f.sections.reduce((n, s) => n + s.criteria.reduce((m, c) => m + (c.weight || 0), 0), 0);
  const invalid = !f.name.trim() || f.sections.some((s) => !s.title.trim() || !s.criteria.length || s.criteria.some((c) => !c.label.trim()));

  const save = async () => {
    setSaving(true);
    try {
      const saved = await api<QaFormDto>(form ? `/qa/forms/${form.id}` : '/qa/forms', {
        method: form ? 'PUT' : 'POST',
        body: JSON.stringify(f),
      });
      message.success('Đã lưu phiếu chấm');
      onSaved(saved);
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={form ? `Sửa phiếu: ${form.name}` : 'Phiếu chấm mới'}
      width={900}
      onCancel={onClose}
      onOk={() => void save()}
      okText="Lưu"
      okButtonProps={{ disabled: invalid }}
      confirmLoading={saving}
      destroyOnHidden
    >
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {form && form.evaluationCount > 0 && (
          <Alert
            type="info"
            showIcon
            message={`Phiếu đã dùng cho ${form.evaluationCount} đánh giá. Các đánh giá cũ giữ nguyên tiêu chí và điểm; thay đổi chỉ áp dụng cho đánh giá mới.`}
          />
        )}
        <Space.Compact style={{ width: '100%' }}>
          <Input placeholder="Tên phiếu" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} aria-label="Tên phiếu" />
        </Space.Compact>
        <Input.TextArea
          placeholder="Mô tả (tùy chọn)"
          rows={2}
          value={f.description ?? ''}
          onChange={(e) => setF({ ...f, description: e.target.value })}
          aria-label="Mô tả phiếu"
        />
        <Space>
          <Switch checked={f.active} onChange={(v) => setF({ ...f, active: v })} aria-label="Đang dùng" />
          <Typography.Text>Đang dùng</Typography.Text>
          <Typography.Text type="secondary">· Tổng trọng số: {totalWeight} (điểm quy về thang 100)</Typography.Text>
        </Space>

        {f.sections.map((s, si) => (
          <Card
            key={s.id}
            size="small"
            title={
              <Input
                value={s.title}
                variant="borderless"
                style={{ fontWeight: 600, paddingLeft: 0 }}
                onChange={(e) => setSection(si, { ...s, title: e.target.value })}
                aria-label={`Tên mục ${si + 1}`}
              />
            }
            extra={
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                disabled={f.sections.length === 1}
                onClick={() => setF({ ...f, sections: f.sections.filter((_, j) => j !== si) })}
                aria-label="Xóa mục"
              />
            }
          >
            <Space direction="vertical" style={{ width: '100%' }}>
              {s.criteria.map((c, ci) => (
                <Space key={c.id} wrap style={{ width: '100%' }} align="start">
                  <Input
                    style={{ width: 360 }}
                    placeholder="Tiêu chí"
                    value={c.label}
                    status={!c.label.trim() ? 'warning' : undefined}
                    onChange={(e) => setCriterion(si, ci, { label: e.target.value })}
                    aria-label={`Tiêu chí ${ci + 1} mục ${si + 1}`}
                  />
                  <Select
                    style={{ width: 130 }}
                    value={c.kind}
                    onChange={(kind) => setCriterion(si, ci, { kind, critical: kind === 'yes_no' ? c.critical : false })}
                    options={[
                      { value: 'yes_no', label: 'Đạt / Không' },
                      { value: 'scale', label: 'Thang 1–5' },
                    ]}
                  />
                  <InputNumber
                    min={1}
                    max={100}
                    value={c.weight}
                    onChange={(v) => setCriterion(si, ci, { weight: v ?? 1 })}
                    addonBefore="Trọng số"
                    style={{ width: 150 }}
                  />
                  <Checkbox
                    checked={c.critical}
                    disabled={c.kind !== 'yes_no'}
                    onChange={(e) => setCriterion(si, ci, { critical: e.target.checked })}
                  >
                    Lỗi nghiêm trọng
                  </Checkbox>
                  <Button
                    size="small"
                    icon={<DeleteOutlined />}
                    disabled={s.criteria.length === 1}
                    onClick={() => setSection(si, { ...s, criteria: s.criteria.filter((_, j) => j !== ci) })}
                    aria-label="Xóa tiêu chí"
                  />
                </Space>
              ))}
              <Button
                size="small"
                icon={<PlusOutlined />}
                onClick={() =>
                  setSection(si, {
                    ...s,
                    criteria: [...s.criteria, { id: newId('c'), label: '', kind: 'yes_no', weight: 10, critical: false }],
                  })
                }
              >
                Thêm tiêu chí
              </Button>
            </Space>
          </Card>
        ))}
        <Button
          icon={<PlusOutlined />}
          onClick={() =>
            setF({
              ...f,
              sections: [
                ...f.sections,
                { id: newId('s'), title: `Mục ${f.sections.length + 1}`, criteria: [{ id: newId('c'), label: '', kind: 'yes_no', weight: 10, critical: false }] },
              ],
            })
          }
        >
          Thêm mục
        </Button>
        <Typography.Text type="secondary">
          "Lỗi nghiêm trọng": nếu chấm "Không đạt" thì cả phiếu được 0 điểm (ví dụ: không xác thực khách, lộ thông tin bảo mật).
        </Typography.Text>
      </Space>
    </Modal>
  );
}
