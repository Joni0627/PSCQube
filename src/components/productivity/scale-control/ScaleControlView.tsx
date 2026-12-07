import React, { useState, useMemo, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Activity, Plus, Trash2, Save, Scale, Calendar, FilterX, RefreshCcw, Clock, HelpCircle, CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { MasterData, ScaleControl, AppUser } from '../../../types';
import { DataTable, Column, TableActions } from '../../ui/DataTable';
import { GlassCard, GlassButton, GlassInput, GlassSelect, ConfirmModal } from '../../ui/GlassUI';
import { cn } from '../../../lib/utils';
import { format, isWithinInterval, parseISO, startOfDay, endOfDay } from 'date-fns';
import { fetchTable } from '../../../lib/dataService';

interface Props {
  masters: MasterData;
  currentUser: AppUser;
  onSave: (report: ScaleControl, isUpdate?: boolean) => void;
  onDelete: (id: string) => void;
  history: ScaleControl[];
  selectedShiftId: string | null;
  selectedDate: string;
}

export default function ScaleControlView({ masters, currentUser, onSave, onDelete, history, selectedShiftId, selectedDate }: Props) {
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const canEdit = useMemo(() => {
    if (currentUser?.profile === 'Administrador') return true;
    const perm = currentUser?.permissions?.find(p => p.viewId === 'SCALE');
    return perm ? perm.level === 'EDIT' : false;
  }, [currentUser]);

  const round4 = (n: number) => Math.round(n * 10000) / 10000;

  // Active tolerances from scale parameters master (Standard: T, % BIAS, % Rango, d, P)
  const activeParams = useMemo(() => {
    const param = masters.scaleParameters?.[0];
    const parseOpt = (val: any): number | null => {
      if (val === undefined || val === null || val === '') return null;
      const num = Number(String(val).replace(',', '.'));
      return isNaN(num) ? null : num;
    };

    const rawBaseT = parseOpt(param?.baseTolerance ?? (param as any)?.tolerancia_base);
    const rawBiasPct = parseOpt(param?.biasPercentage ?? (param as any)?.porcentaje_bias);
    const rawRangePct = parseOpt(param?.rangePercentage ?? (param as any)?.porcentaje_rango);
    const rawScaleDiv = parseOpt(param?.scaleDivision ?? (param as any)?.division_escala);
    const rawDefPattern = parseOpt(param?.defaultPatternWeight ?? (param as any)?.peso_patron_default);

    const legacyPosBias = parseOpt(param?.positiveBiasTolerance ?? (param as any)?.tolerancia_positiva_bias);
    const legacyNegBias = parseOpt(param?.negativeBiasTolerance ?? (param as any)?.tolerancia_negativa_bias);
    const legacyPosRange = parseOpt(param?.positiveRangeTolerance ?? (param as any)?.tolerancia_positiva_rango);

    const baseTolerance = rawBaseT !== null ? Math.abs(rawBaseT) : 1.8;
    const biasPercentage = rawBiasPct !== null ? Math.abs(rawBiasPct) : 10;
    const rangePercentage = rawRangePct !== null ? Math.abs(rawRangePct) : 5;
    const scaleDivision = rawScaleDiv !== null ? Math.abs(rawScaleDiv) : 0;
    const defaultPatternWeight = rawDefPattern !== null && rawDefPattern > 0 ? Math.abs(rawDefPattern) : 30;

    const usesFormula = rawBaseT !== null || rawBiasPct !== null || rawRangePct !== null || !param;

    const positiveBiasTolerance = usesFormula
      ? round4(baseTolerance * (biasPercentage / 100))
      : Math.abs(legacyPosBias ?? 0.18);
    const negativeBiasTolerance = usesFormula
      ? -positiveBiasTolerance
      : -Math.abs(legacyNegBias ?? positiveBiasTolerance);

    const theoreticalRangeLimit = usesFormula
      ? round4(baseTolerance * (rangePercentage / 100))
      : Math.abs(legacyPosRange ?? 0.09);

    const twoD = round4(2 * scaleDivision);
    const operationalRangeLimit = scaleDivision > 0
      ? Math.max(theoreticalRangeLimit, twoD)
      : theoreticalRangeLimit;
    const usesOperationalFloor = scaleDivision > 0 && twoD > theoreticalRangeLimit;

    return {
      baseTolerance,
      biasPercentage,
      rangePercentage,
      scaleDivision,
      defaultPatternWeight,
      positiveBiasTolerance,
      negativeBiasTolerance,
      theoreticalRangeLimit,
      operationalRangeLimit,
      usesOperationalFloor,
      positiveRangeTolerance: operationalRangeLimit,
      negativeRangeTolerance: -operationalRangeLimit,
    };
  }, [masters.scaleParameters]);

  const isBiasOutOfSpec = (biasVal: number) => {
    const b = round4(biasVal);
    return b > round4(activeParams.positiveBiasTolerance) || b < round4(activeParams.negativeBiasTolerance);
  };

  const isRangeOutOfSpec = (rangeVal: number) => {
    return round4(rangeVal) > round4(activeParams.operationalRangeLimit);
  };
  
  // Range for audits
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');

  const [localRangeHistory, setLocalRangeHistory] = useState<ScaleControl[] | null>(null);
  const [isRangeLoading, setIsRangeLoading] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  useEffect(() => {
    if (dateFrom && dateTo) {
      let active = true;
      setIsRangeLoading(true);
      fetchTable("CONTROL_BALANZAV2", true, { dateFrom, dateTo }, "ScaleControlView.range")
        .then(result => {
          if (active && result.success && result.data) {
            setLocalRangeHistory(result.data as ScaleControl[]);
          }
        })
        .catch(err => {
          console.warn("Error loading range for scale controls:", err);
        })
        .finally(() => {
          if (active) {
            setIsRangeLoading(false);
          }
        });
      return () => {
        active = false;
      };
    } else {
      setLocalRangeHistory(null);
    }
  }, [dateFrom, dateTo, refreshTrigger]);

  const [formData, setFormData] = useState<Partial<ScaleControl>>({
    hac: '',
    weight1: 0,
    weight2: 0,
    weight3: 0,
    patternWeight: 30, // Default pattern weight from standard
    observations: ''
  });
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Filter HACS to only show Scales based on the new isScale flag
  const scaleHacs = masters.hacs.filter(h => h.isScale);

  // Filter history based on range or selectedDate (independent of the shift as requested)
  const filteredHistory = useMemo(() => {
    const baseList = localRangeHistory !== null ? localRangeHistory : history;
    if (dateFrom && dateTo) {
      try {
        const start = startOfDay(parseISO(dateFrom));
        const end = endOfDay(parseISO(dateTo));
        return baseList.filter(item => {
          if (!item) return false;
          const itemDate = parseISO(item.date);
          return isWithinInterval(itemDate, { start, end });
        });
      } catch (e) {
        return baseList;
      }
    }
    return baseList.filter(item => {
      if (!item) return false;
      const isSameDate = item.date === selectedDate;
      return isSameDate;
    });
  }, [history, localRangeHistory, dateFrom, dateTo, selectedDate]);

  // Group filtered history by Date -> Shift
  const groupedHistory = useMemo(() => {
    if (!filteredHistory || filteredHistory.length === 0) return [];

    const dateMap: Record<string, Record<string, ScaleControl[]>> = {};

    filteredHistory.forEach((item) => {
      if (!item || !item.date) return;
      const d = item.date;
      const s = item.shiftId || 'SIN_TURNO';

      if (!dateMap[d]) {
        dateMap[d] = {};
      }
      if (!dateMap[d][s]) {
        dateMap[d][s] = [];
      }
      dateMap[d][s].push(item);
    });

    // Sort dates descending (newest dates first)
    const sortedDates = Object.keys(dateMap).sort((a, b) => b.localeCompare(a));

    return sortedDates.map((dateStr) => {
      let formattedDate = dateStr;
      try {
        formattedDate = format(parseISO(dateStr), 'dd/MM/yyyy');
      } catch (e) {
        formattedDate = dateStr;
      }

      const shiftsMap = dateMap[dateStr];
      const shiftKeys = Object.keys(shiftsMap).sort((a, b) => a.localeCompare(b));

      const shifts = shiftKeys.map((shiftId) => {
        const shiftObj = masters.shifts?.find(
          (s) => s.id === shiftId || s.name === shiftId
        );
        const shiftName = shiftObj?.name || (shiftId === 'SIN_TURNO' ? 'Sin Turno' : shiftId);
        const records = shiftsMap[shiftId];

        return {
          shiftId,
          shiftName,
          records,
        };
      });

      const totalRecords = shifts.reduce((acc, curr) => acc + curr.records.length, 0);

      return {
        date: dateStr,
        formattedDate,
        shifts,
        totalRecords,
      };
    });
  }, [filteredHistory, masters.shifts]);

  const parseWeightNum = (val: any): number => {
    if (typeof val === 'number') return isNaN(val) ? 0 : val;
    if (typeof val === 'string') {
      const parsed = parseFloat(val.replace(',', '.').trim());
      return isNaN(parsed) ? 0 : parsed;
    }
    return 0;
  };

  const formatRowDate = (d: string | undefined): string => {
    if (!d) return '-';
    try {
      const dmy = d.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
      if (dmy) {
        return `${dmy[1].padStart(2, '0')}/${dmy[2].padStart(2, '0')}/${dmy[3]}`;
      }
      return format(parseISO(d), 'dd/MM/yyyy');
    } catch {
      return d;
    }
  };

  // Computed fields (Standard: X̄ = (X1+X2+X3)/3, Bi = X̄ - P, R = Xmáx - Xmín)
  const computed = useMemo(() => {
    const p1 = parseWeightNum(formData.weight1);
    const p2 = parseWeightNum(formData.weight2);
    const p3 = parseWeightNum(formData.weight3);
    const pPatron = parseWeightNum(formData.patternWeight) || activeParams.defaultPatternWeight;

    const average = (p1 + p2 + p3) / 3;
    const bias = average - pPatron;
    const range = Math.max(p1, p2, p3) - Math.min(p1, p2, p3);
    const hasMeasurements = p1 > 0 || p2 > 0 || p3 > 0;

    return { 
      average: isNaN(average) ? 0 : average, 
      bias: isNaN(bias) ? 0 : bias, 
      range: isNaN(range) ? 0 : range,
      hasMeasurements
    };
  }, [formData.weight1, formData.weight2, formData.weight3, formData.patternWeight, activeParams.defaultPatternWeight]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!formData.hac) return;

    let targetDate = editingId ? (formData.date || selectedDate) : selectedDate;
    // Normalize date to ISO YYYY-MM-DD
    const dmy = targetDate?.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmy) {
      targetDate = `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    }

    const report: ScaleControl = {
      id: editingId || `BAL-${Math.random().toString(36).substr(2, 6).toUpperCase()}`,
      date: targetDate,
      userId: editingId ? (formData.userId || currentUser?.dni || '') : (currentUser?.dni || ''),
      userName: editingId ? (formData.userName || currentUser?.name || '') : (currentUser?.name || ''),
      shiftId: editingId ? (formData.shiftId || selectedShiftId || '') : (selectedShiftId || ''),
      hac: formData.hac || '',
      weight1: parseWeightNum(formData.weight1),
      weight2: parseWeightNum(formData.weight2),
      weight3: parseWeightNum(formData.weight3),
      patternWeight: parseWeightNum(formData.patternWeight) || activeParams.defaultPatternWeight,
      average: computed.average,
      bias: computed.bias,
      range: computed.range,
      observations: formData.observations || ''
    };

    const isUpdate = !!editingId;
    onSave(report, isUpdate);
    if (localRangeHistory) {
      setLocalRangeHistory(prev => {
        if (!prev) return prev;
        const exists = prev.some(item => item.id === report.id);
        if (exists) {
          return prev.map(item => item.id === report.id ? report : item);
        } else {
          return [report, ...prev];
        }
      });
    }

    setIsFormOpen(false);
    setEditingId(null);
    setFormData({ weight1: 0, weight2: 0, weight3: 0, patternWeight: activeParams.defaultPatternWeight, observations: '' });
  };

  const columns: Column<ScaleControl>[] = [
    { header: 'Fecha', accessor: (row) => <span className="text-[10px] opacity-70">{formatRowDate(row.date)}</span> },
    { header: 'HAC', accessor: (row) => <span className="font-bold text-primary">{row.hac}</span> },
    { header: 'Turno', accessor: (row) => <span className="text-xs font-semibold text-text-muted">{masters.shifts?.find(s => s.id === row.shiftId)?.name || row.shiftId || 'N/A'}</span> },
    {
      header: 'Maquinista',
      accessor: (row) => (
        <div className="py-1">
          <div className="text-[11px] font-bold text-text-main">
            {row.userName || <span className="text-text-muted/80 italic">Sin registrar</span>}
          </div>
          {row.userId && (
            <div className="text-[9px] font-mono text-text-muted">
              DNI: {row.userId}
            </div>
          )}
        </div>
      )
    },
    { header: 'P1', accessor: (row) => row.weight1.toFixed(2) },
    { header: 'P2', accessor: (row) => row.weight2.toFixed(2) },
    { header: 'P3', accessor: (row) => row.weight3.toFixed(2) },
    { header: 'Patrón', accessor: (row) => row.patternWeight.toFixed(2) },
    { header: 'Media', accessor: (row) => <span className="font-bold">{row.average.toFixed(2)}</span> },
    { 
      header: 'Bias', 
      accessor: (row) => {
        const isBiasError = isBiasOutOfSpec(row.bias);
        return (
          <span className={cn(
            "font-mono font-bold",
            isBiasError ? "text-red-500" : "text-green-500"
          )}>
            {row.bias > 0 ? `+${row.bias.toFixed(2)}` : row.bias.toFixed(2)}
          </span>
        );
      }
    },
    { 
      header: 'Rango', 
      accessor: (row) => {
        const isRangeError = isRangeOutOfSpec(row.range);
        return (
          <span className={cn(
            "font-mono font-bold",
            isRangeError ? "text-red-500" : "text-green-500"
          )}>
            {row.range.toFixed(2)}
          </span>
        );
      }
    },
    {
      header: 'Estado',
      accessor: (row) => {
        const isRejected = isBiasOutOfSpec(row.bias) || isRangeOutOfSpec(row.range);
        return (
          <span className={cn(
            "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border",
            isRejected
              ? "bg-red-500/15 text-red-500 border-red-500/30"
              : "bg-emerald-500/15 text-emerald-500 border-emerald-500/30"
          )}>
            {isRejected ? <AlertTriangle size={11} /> : <CheckCircle2 size={11} />}
            {isRejected ? 'Rechazado' : 'Aprobado'}
          </span>
        );
      }
    },
    { 
      header: 'Acciones', 
      align: 'right',
      accessor: (row) => canEdit ? (
        <TableActions 
          onEdit={() => {
            setFormData({
              ...row,
              weight1: row.weight1 !== undefined && row.weight1 !== null ? String(row.weight1) : '',
              weight2: row.weight2 !== undefined && row.weight2 !== null ? String(row.weight2) : '',
              weight3: row.weight3 !== undefined && row.weight3 !== null ? String(row.weight3) : '',
              patternWeight: row.patternWeight !== undefined && row.patternWeight !== null ? String(row.patternWeight) : String(activeParams.defaultPatternWeight),
              observations: row.observations || ''
            });
            setEditingId(row.id);
            setIsFormOpen(true);
          }}
          onDelete={() => setDeletingId(row.id)}
        />
      ) : (
        <span className="text-[9px] font-bold text-text-muted/40 uppercase tracking-tighter">Lectura</span>
      )
    }
  ];

  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-surface/50 p-4 rounded-2xl border border-border">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center text-primary border border-primary/20">
            <Scale size={24} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold tracking-tight">Control de Balanzas</h2>
              <button
                type="button"
                onClick={() => setIsHelpOpen(true)}
                title="Ver estándar de cálculo y criterios de aceptación"
                aria-label="Ver estándar de cálculo y criterios de aceptación"
                className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-primary/10 hover:bg-primary/20 text-primary border border-primary/25 dark:bg-white/10 dark:hover:bg-white/20 dark:text-white dark:border-white/25 transition-all active:scale-95"
              >
                <HelpCircle size={15} />
              </button>
            </div>
            <p className="text-xs text-text-muted">
              Verificación de precisión y exactitud · Límites: |Bi| ≤ {activeParams.positiveBiasTolerance.toFixed(2)} kg · R ≤ {activeParams.operationalRangeLimit.toFixed(2)} kg
            </p>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full md:w-auto">
          <div className="flex items-center gap-2 px-3 py-1.5 bg-bg/50 rounded-xl border border-border justify-between sm:justify-start">
            <div className="flex items-center gap-2">
              {isRangeLoading ? (
                <RefreshCcw size={14} className="text-primary animate-spin shrink-0" />
              ) : (
                (dateFrom && dateTo) ? (
                  <button 
                    onClick={() => setRefreshTrigger(p => p + 1)} 
                    title="Actualizar rango de datos" 
                    className="hover:text-primary transition-colors shrink-0 text-text-muted"
                  >
                    <RefreshCcw size={14} className="shrink-0" />
                  </button>
                ) : (
                  <Calendar size={14} className="text-primary shrink-0" />
                )
              )}
              <input 
                type="date" 
                value={dateFrom} 
                onChange={e => setDateFrom(e.target.value)}
                onClick={(e) => {
                  try {
                    e.currentTarget.showPicker();
                  } catch (err) {}
                }}
                className="bg-transparent border-none text-[11px] p-0 focus:ring-0 uppercase font-bold text-text-main max-w-[110px] xs:max-w-none cursor-pointer [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-80 dark:[&::-webkit-calendar-picker-indicator]:invert"
              />
              <span className="text-[10px] text-text-muted font-bold">A</span>
              <input 
                type="date" 
                value={dateTo} 
                onChange={e => setDateTo(e.target.value)}
                onClick={(e) => {
                  try {
                    e.currentTarget.showPicker();
                  } catch (err) {}
                }}
                className="bg-transparent border-none text-[11px] p-0 focus:ring-0 uppercase font-bold text-text-main max-w-[110px] xs:max-w-none cursor-pointer [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-80 dark:[&::-webkit-calendar-picker-indicator]:invert"
              />
            </div>
            {(dateFrom || dateTo) && (
              <button onClick={() => { setDateFrom(''); setDateTo(''); }} className="p-1 hover:text-danger ml-1 shrink-0">
                <FilterX size={14} />
               </button>
            )}
          </div>
          {canEdit && (
            <GlassButton onClick={() => { setEditingId(null); setFormData({ hac: '', weight1: '', weight2: '', weight3: '', patternWeight: String(activeParams.defaultPatternWeight), observations: '' }); setIsFormOpen(true); }} className="h-10 px-4 w-full sm:w-auto justify-center">
              <Plus size={18} /> <span className="inline ml-2">Nuevo Control</span>
            </GlassButton>
          )}
        </div>
      </div>

      {/* Modal de Edición / Creación Flotante */}
      <AnimatePresence>
        {isFormOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/70 backdrop-blur-md overflow-y-auto">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 15 }} 
              animate={{ opacity: 1, scale: 1, y: 0 }} 
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-4xl max-h-[90vh] my-auto"
            >
              <GlassCard className="p-6 md:p-8 overflow-hidden shadow-2xl border border-white/20 bg-surface/95 dark:bg-surface/95">
                <div className="flex items-center justify-between pb-4 mb-6 border-b border-border">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary border border-primary/20">
                      <Scale size={20} />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold uppercase tracking-wider text-text-main">
                        {editingId ? 'Editar Control de Balanza' : 'Nuevo Control de Balanza'}
                      </h3>
                      <p className="text-xs text-text-muted">Ingrese o modifique los valores de pesaje y patrón</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIsHelpOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-primary bg-primary/10 hover:bg-primary/20 border border-primary/25 dark:text-white dark:bg-white/10 dark:hover:bg-white/20 dark:border-white/25 transition-all active:scale-95"
                      title="Ver fórmulas y criterios del estándar"
                    >
                      <HelpCircle size={15} />
                      <span className="hidden sm:inline">Estándar</span>
                    </button>
                    <button 
                      onClick={() => { setIsFormOpen(false); setEditingId(null); }} 
                      className="p-2 rounded-xl text-text-muted hover:text-text-main hover:bg-bg/80 transition-all active:scale-95"
                      title="Cerrar ventana"
                    >
                      <Plus className="rotate-45" size={20} />
                    </button>
                  </div>
                </div>
                
                <form onSubmit={handleSubmit} className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 md:gap-6">
                    <GlassSelect 
                      label="HAC (Balanza)" 
                      options={scaleHacs.map(h => ({ label: `${h.hac} - ${h.detail}`, value: h.hac }))}
                      value={formData.hac}
                      onChange={e => setFormData({...formData, hac: e.target.value})}
                      required
                    />
                    <GlassInput 
                      type="text" 
                      inputMode="decimal"
                      label="Peso #1 (kg)" 
                      value={formData.weight1 ?? ''} 
                      onChange={e => {
                        const val = e.target.value.replace(',', '.');
                        if (val === '' || /^-?\d*\.?\d*$/.test(val)) {
                          setFormData({...formData, weight1: val});
                        }
                      }} 
                    />
                    <GlassInput 
                      type="text" 
                      inputMode="decimal"
                      label="Peso #2 (kg)" 
                      value={formData.weight2 ?? ''} 
                      onChange={e => {
                        const val = e.target.value.replace(',', '.');
                        if (val === '' || /^-?\d*\.?\d*$/.test(val)) {
                          setFormData({...formData, weight2: val});
                        }
                      }} 
                    />
                    <GlassInput 
                      type="text" 
                      inputMode="decimal"
                      label="Peso #3 (kg)" 
                      value={formData.weight3 ?? ''} 
                      onChange={e => {
                        const val = e.target.value.replace(',', '.');
                        if (val === '' || /^-?\d*\.?\d*$/.test(val)) {
                          setFormData({...formData, weight3: val});
                        }
                      }} 
                    />
                    <GlassInput 
                      type="text" 
                      inputMode="decimal"
                      label="Peso Patrón (kg)" 
                      value={formData.patternWeight ?? ''} 
                      onChange={e => {
                        const val = e.target.value.replace(',', '.');
                        if (val === '' || /^-?\d*\.?\d*$/.test(val)) {
                          setFormData({...formData, patternWeight: val});
                        }
                      }} 
                    />
                    
                    <div className="bg-bg/60 p-4 rounded-xl border border-border flex flex-col justify-center">
                      <span className="text-[10px] uppercase font-bold text-text-muted mb-1">Media (Promedio)</span>
                      <span className="text-xl font-mono font-bold text-primary">{computed.average.toFixed(2)}</span>
                    </div>
                    
                    <div className="bg-bg/60 p-4 rounded-xl border border-border flex flex-col justify-center">
                      <span className="text-[10px] uppercase font-bold text-text-muted mb-1">Sesgo / Bias (X̄ - P)</span>
                      {(() => {
                        const isBiasError = computed.hasMeasurements && isBiasOutOfSpec(computed.bias);
                        return (
                          <>
                            <span className={cn("text-xl font-mono font-bold", !computed.hasMeasurements ? "text-text-muted" : isBiasError ? "text-red-400" : "text-green-400")}>
                              {computed.bias > 0 ? `+${computed.bias.toFixed(2)}` : computed.bias.toFixed(2)}
                            </span>
                            <span className="text-[10px] text-text-muted mt-0.5">
                              Límite: |Bi| ≤ {activeParams.positiveBiasTolerance.toFixed(2)} kg ({activeParams.biasPercentage}% de T)
                            </span>
                          </>
                        );
                      })()}
                    </div>

                    <div className="bg-bg/60 p-4 rounded-xl border border-border flex flex-col justify-center">
                      <span className="text-[10px] uppercase font-bold text-text-muted mb-1">Rango / Repetibilidad (R)</span>
                      {(() => {
                        const isRangeError = computed.hasMeasurements && isRangeOutOfSpec(computed.range);
                        return (
                          <>
                            <span className={cn("text-xl font-mono font-bold", !computed.hasMeasurements ? "text-text-muted" : isRangeError ? "text-red-400" : "text-green-400")}>
                              {computed.range.toFixed(2)}
                            </span>
                            <span className="text-[10px] text-text-muted mt-0.5">
                              Límite: R ≤ {activeParams.operationalRangeLimit.toFixed(2)} kg ({activeParams.usesOperationalFloor ? '2d operativo' : `${activeParams.rangePercentage}% de T`})
                            </span>
                          </>
                        );
                      })()}
                    </div>
                  </div>

                  {computed.hasMeasurements && (() => {
                    const isRejected = isBiasOutOfSpec(computed.bias) || isRangeOutOfSpec(computed.range);
                    return (
                      <div className={cn(
                        "p-3.5 rounded-xl border flex items-start gap-3",
                        isRejected
                          ? "bg-red-500/10 border-red-500/30 text-red-400"
                          : "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
                      )}>
                        {isRejected ? <AlertTriangle size={18} className="shrink-0 mt-0.5" /> : <CheckCircle2 size={18} className="shrink-0 mt-0.5" />}
                        <div className="text-xs leading-relaxed">
                          <span className="font-extrabold uppercase tracking-wider">
                            {isRejected ? 'Resultado RECHAZADO' : 'Resultado APROBADO'}
                          </span>
                          <p className="text-text-muted mt-0.5">
                            {isRejected
                              ? 'Uno o ambos parámetros superan el límite establecido. Detener la producción, notificar de inmediato al Supervisor de Expedición y solicitar calibración a Mantenimiento / Instrumental.'
                              : `Se cumplen simultáneamente |Bi| ≤ ${activeParams.positiveBiasTolerance.toFixed(2)} kg y R ≤ ${activeParams.operationalRangeLimit.toFixed(2)} kg. La balanza queda habilitada para producir.`}
                          </p>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2">
                    <div className="md:col-span-2">
                      <GlassInput 
                        label="Observaciones" 
                        value={formData.observations} 
                        onChange={e => setFormData({...formData, observations: e.target.value})} 
                      />
                    </div>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
                      <GlassButton 
                        variant="secondary" 
                        type="button" 
                        onClick={() => { setIsFormOpen(false); setEditingId(null); }} 
                        className="w-full sm:flex-1 h-11"
                      >
                        Cancelar
                      </GlassButton>
                      <GlassButton type="submit" className="w-full sm:flex-1 h-11">
                        <Save size={16} className="shrink-0" /> Guardar
                      </GlassButton>
                    </div>
                  </div>
                </form>
              </GlassCard>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Grouped History List by Date and Shift */}
      {groupedHistory.length === 0 ? (
        <GlassCard className="overflow-hidden border border-white/10 shadow-2xl">
          <DataTable data={[]} columns={columns} />
        </GlassCard>
      ) : (
        <div className="space-y-8">
          {groupedHistory.map((dateGroup) => (
            <div key={dateGroup.date} className="space-y-4">
              {/* Date Group Header */}
              <div className="flex items-center gap-3 px-1 border-b border-border/50 pb-2">
                <div className="flex items-center gap-2 bg-primary/10 border border-primary/20 px-3 py-1 rounded-xl text-primary font-bold text-xs">
                  <Calendar size={14} />
                  <span>{dateGroup.formattedDate}</span>
                </div>
                <span className="text-xs text-text-muted font-medium">
                  {dateGroup.totalRecords} {dateGroup.totalRecords === 1 ? 'registro' : 'registros'}
                </span>
              </div>

              {/* Shift Groups */}
              <div className="space-y-4 pl-1 sm:pl-3">
                {dateGroup.shifts.map((shiftGroup) => (
                  <div key={shiftGroup.shiftId} className="space-y-2">
                    {/* Shift Badge Header */}
                    <div className="flex items-center justify-between gap-3 bg-bg/40 px-3 py-1.5 rounded-lg border border-border/40">
                      <div className="flex items-center gap-2">
                        <Clock size={13} className="text-primary shrink-0" />
                        <span className="text-xs font-bold text-text-main uppercase tracking-wider">
                          {shiftGroup.shiftName}
                        </span>
                        <span className="text-[10px] bg-primary/10 text-primary px-2 py-0.5 rounded-full font-bold">
                          {shiftGroup.records.length} {shiftGroup.records.length === 1 ? 'control' : 'controles'}
                        </span>
                      </div>
                    </div>

                    {/* Records Table for this Shift */}
                    <GlassCard className="overflow-hidden border border-white/10 shadow-lg">
                      <DataTable data={shiftGroup.records} columns={columns} />
                    </GlassCard>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal de Ayuda: Estándar de Cálculo */}
      <AnimatePresence>
        {isHelpOpen && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center p-4 sm:p-6 bg-black/75 backdrop-blur-md overflow-y-auto"
            onClick={() => setIsHelpOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-3xl max-h-[90vh] my-auto overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <GlassCard className="p-5 sm:p-7 shadow-2xl border border-white/20 bg-surface/95 dark:bg-surface/95 space-y-5">
                <div className="flex items-start justify-between gap-4 pb-4 border-b border-border">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary border border-primary/20 dark:bg-white/10 dark:text-white dark:border-white/20 flex items-center justify-center shrink-0">
                      <HelpCircle size={20} />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold uppercase tracking-wider text-text-main">
                        Estándar de Cálculo — Control de Balanzas
                      </h3>
                      <p className="text-xs text-text-muted">
                        Fórmulas, criterios de aceptación y toma de decisión vigentes
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsHelpOpen(false)}
                    className="p-2 rounded-xl text-text-muted hover:text-text-main hover:bg-bg/80 transition-all active:scale-95"
                    title="Cerrar ayuda"
                  >
                    <X size={18} />
                  </button>
                </div>

                {/* Parámetros vigentes del maestro */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="bg-bg/60 p-2.5 rounded-xl border border-border">
                    <div className="text-[10px] uppercase font-bold text-text-muted">Patrón Nominal (P)</div>
                    <div className="text-sm font-mono font-bold text-text-main">{activeParams.defaultPatternWeight.toFixed(2)} kg</div>
                  </div>
                  <div className="bg-bg/60 p-2.5 rounded-xl border border-border">
                    <div className="text-[10px] uppercase font-bold text-text-muted">Tolerancia Base (T)</div>
                    <div className="text-sm font-mono font-bold text-primary dark:text-white">{activeParams.baseTolerance.toFixed(2)} kg</div>
                  </div>
                  <div className="bg-bg/60 p-2.5 rounded-xl border border-border">
                    <div className="text-[10px] uppercase font-bold text-text-muted">Criterio BIAS</div>
                    <div className="text-sm font-mono font-bold text-emerald-500">{activeParams.biasPercentage}% de T</div>
                  </div>
                  <div className="bg-bg/60 p-2.5 rounded-xl border border-border">
                    <div className="text-[10px] uppercase font-bold text-text-muted">Criterio Rango</div>
                    <div className="text-sm font-mono font-bold text-emerald-500">{activeParams.rangePercentage}% de T</div>
                  </div>
                </div>

                {/* Tabla del estándar */}
                <div className="space-y-2">
                  <p className="text-xs text-text-muted">
                    Con las tres mediciones obtenidas (<span className="font-mono font-semibold text-text-main">X1, X2, X3</span>) se determinan los siguientes parámetros:
                  </p>
                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-primary/15 text-text-main border-b border-border">
                          <th className="p-3 font-bold">Parámetro</th>
                          <th className="p-3 font-bold">Fórmula</th>
                          <th className="p-3 font-bold">Criterio de aceptación</th>
                          <th className="p-3 font-bold">Valor límite (T = {activeParams.baseTolerance.toFixed(2)} kg)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border bg-bg/40">
                        <tr>
                          <td className="p-3 font-bold text-text-main align-top">Promedio (X̄)</td>
                          <td className="p-3 font-mono text-text-main align-top">X̄ = (X1 + X2 + X3) / 3</td>
                          <td className="p-3 text-text-muted align-top">Base de cálculo para el BIAS</td>
                          <td className="p-3 text-text-main align-top">
                            Referencia nominal: <span className="font-mono font-bold">{activeParams.defaultPatternWeight.toFixed(2)} kg</span>
                          </td>
                        </tr>
                        <tr>
                          <td className="p-3 font-bold text-text-main align-top">Sesgo / BIAS (Bi)</td>
                          <td className="p-3 font-mono text-text-main align-top">
                            Bi = X̄ - P
                            <div className="text-[10px] text-text-muted font-sans mt-0.5">
                              (siendo P = {activeParams.defaultPatternWeight.toFixed(2)} kg)
                            </div>
                          </td>
                          <td className="p-3 text-text-muted align-top">
                            Valor absoluto menor o igual al {activeParams.biasPercentage}% de la tolerancia:
                            <div className="font-mono font-bold text-text-main mt-0.5">|Bi| ≤ {activeParams.biasPercentage}% de T</div>
                          </td>
                          <td className="p-3 font-mono font-bold text-emerald-500 align-top">
                            |Bi| ≤ {activeParams.positiveBiasTolerance.toFixed(2)} kg ({Math.round(activeParams.positiveBiasTolerance * 1000)} g)
                          </td>
                        </tr>
                        <tr>
                          <td className="p-3 font-bold text-text-main align-top">Rango / Repetibilidad (R)</td>
                          <td className="p-3 font-mono text-text-main align-top">R = Xmáx - Xmín</td>
                          <td className="p-3 text-text-muted align-top">
                            Menor o igual al {activeParams.rangePercentage}% de la tolerancia:
                            <div className="font-mono font-bold text-text-main mt-0.5">R ≤ {activeParams.rangePercentage}% de T</div>
                          </td>
                          <td className="p-3 font-mono font-bold text-emerald-500 align-top">
                            <div>R ≤ {activeParams.theoreticalRangeLimit.toFixed(2)} kg ({Math.round(activeParams.theoreticalRangeLimit * 1000)} g)*</div>
                            {activeParams.usesOperationalFloor && (
                              <div className="text-[10px] text-amber-500 font-sans font-semibold mt-1">
                                Operativo activo (2d): ≤ {activeParams.operationalRangeLimit.toFixed(2)} kg ({Math.round(activeParams.operationalRangeLimit * 1000)} g)
                              </div>
                            )}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p className="text-[11px] italic text-text-muted leading-relaxed">
                    *Nota operativa sobre resolución de balanza: Para equipos cuya división de escala sea d = 50 g (0,05 kg), se adoptará un límite operativo de Rango de 0,10 kg (100 g), equivalente a 2d, con el fin de evitar rechazos por redondeo digital.
                  </p>
                </div>

                {/* Toma de decisión */}
                <div className="space-y-2.5 pt-2 border-t border-border">
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-primary dark:text-white">
                    Registro y toma de decisión
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-500">
                        <CheckCircle2 size={14} />
                        <span>1. Resultado APROBADO (verde)</span>
                      </div>
                      <p className="text-[11px] text-text-muted leading-relaxed">
                        Se cumplen simultáneamente <span className="font-mono font-semibold text-text-main">|Bi| ≤ {activeParams.positiveBiasTolerance.toFixed(2)} kg</span> y <span className="font-mono font-semibold text-text-main">R ≤ {activeParams.theoreticalRangeLimit.toFixed(2)} kg</span> (o {activeParams.operationalRangeLimit.toFixed(2)} kg si d = 50 g). La balanza queda habilitada para producir.
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-red-500">
                        <AlertTriangle size={14} />
                        <span>2. Resultado RECHAZADO (rojo)</span>
                      </div>
                      <p className="text-[11px] text-text-muted leading-relaxed">
                        Uno o ambos parámetros superan el límite establecido. El operador deberá <strong className="text-text-main">detener la producción</strong>, notificar de inmediato al Supervisor de Expedición y solicitar la calibración a Mantenimiento / Instrumental antes de reanudar el despacho.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <GlassButton type="button" onClick={() => setIsHelpOpen(false)} className="px-6 h-10">
                    Entendido
                  </GlassButton>
                </div>
              </GlassCard>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <ConfirmModal 
        isOpen={!!deletingId} 
        onClose={() => setDeletingId(null)} 
        onConfirm={() => { 
          if (deletingId) { 
            onDelete(deletingId); 
            if (localRangeHistory) {
              setLocalRangeHistory(prev => prev ? prev.filter(item => item.id !== deletingId) : null);
            }
          } 
          setDeletingId(null); 
        }}
        title="Eliminar Registro"
        message="¿Estás seguro de eliminar este control de balanza?"
      />
    </motion.div>
  );
}
