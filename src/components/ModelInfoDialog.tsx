
/**
 * ModelInfoDialog Component
 * =========================
 *
 * @synopsis
 * A React dialog component that displays information about trained alignment models
 * and provides configuration controls for alignment settings.
 *
 * @description
 * ModelInfoDialog presents detailed information about trained alignment models, including
 * book-specific statistics, alignment memory usage, and training status. It also provides
 * a user interface for configuring alignment behavior through toggles and input fields.
 * 
 * The dialog allows users to:
 * - View current book alignment information
 * - See training statistics for aligned verses
 * - Configure alignment settings like auto-training and n-gram length
 * - Delete alignment data for specific books
 * - View global alignment memory statistics
 *
 * The component uses styled dialog elements with a modal overlay and supports both
 * boolean toggles and numeric input fields for configuration options.
 *
 * @properties
 * The component accepts props for model information, callbacks, and localization
 *
 * @requirements
 * - Requires TAlignmentMetaData from WorkerComTypes
 * - Needs translation function for internationalization
 * - Requires callbacks for configuration changes and book deletion
 */

import React from 'react';
import {
    TAlignmentMetaData,
    TAlignmentSuggestionsConfig,
} from '@/workers/WorkerComTypes';
import {getTestamentStr} from "@/hooks/useAlignmentSuggestions";
import {MAX_COMPLEXITY, MIN_COMPLEXITY} from "@/common/constants";
import {DEFAULT_LOOKUP_OPTIONS} from "@/suggester/LookupSuggester";

// Dialog styles component
const DialogOverlay: React.FC<{
    children: React.ReactNode,
    onClose: () => void,
}> = ({children, onClose}) => (
    <div
        style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.5)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            zIndex: 1000,
            padding: '20px'
        }}
        onClick={onClose}
    >
        <div
            style={{
                backgroundColor: 'white',
                borderRadius: '8px',
                padding: '24px',
                maxWidth: '600px',
                maxHeight: '100%',
                width: '100%',
                minWidth: '400px',
                boxShadow: '0 4px 20px rgba(0, 0, 0, 0.15)',
                border: '1px solid #e0e0e0',
                display: 'flex',
                flexDirection: 'column',
                overflowY: 'auto'
            }}
            onClick={(e) => e.stopPropagation()}
        >
            {children}
        </div>
    </div>
);

// Add this component for the integer input
const IntegerInput: React.FC<{
    /** Unique identifier for the input field */
    id: string,
    /** Display label for the input field */
    label: string,
    /** Minimum allowed value */
    min: number,
    /** Maximum allowed value */
    max: number,
    /** Configuration variable name to update */
    variable: string,
    /** Current value of the input */
    value: number | undefined,
    /** Callback when value changes */
    onChange: (variable: string, value: number) => void,
    /** Optional description text shown below the input */
    description?: string
}> = ({ id, label, min, max, variable, value, onChange, description }) => {
    const [inputValue, setInputValue] = React.useState(value?.toString() || '');

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newValue = e.target.value;
        setInputValue(newValue);

        // Convert to number and validate
        const numValue = parseInt(newValue, 10);
        if (!isNaN(numValue) && numValue >= min && numValue <= max) {
            onChange(variable, numValue);
        }
    };

    const handleBlur = () => {
        // When blurring, ensure the displayed value is valid
        const numValue = parseInt(inputValue, 10);
        if (isNaN(numValue) || numValue < min || numValue > max) {
            // Reset to previous valid value or min
            setInputValue((value || min).toString());
        }
    };

    return (
        <div style={{ marginBottom: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
                <label
                    htmlFor={id}
                    style={{
                        marginRight: '8px',
                        fontWeight: 500,
                        color: '#2c3e50',
                        width: '220px'
                    }}
                >
                    {label}
                </label>
                <input
                    id={id}
                    type="number"
                    min={min}
                    max={max}
                    value={inputValue}
                    onChange={handleChange}
                    onBlur={handleBlur}
                    style={{
                        width: 'fit-content',
                        padding: '4px 8px',
                        border: '1px solid #ddd',
                        borderRadius: '4px',
                        fontSize: '16px'
                    }}
                />
            </div>
            {description && (
                <div style={{ fontSize: '14px', color: '#7f8c8d', marginTop: '4px', paddingLeft: '4px' }}>
                    {description}
                </div>
            )}
        </div>
    );
};

const ToggleSwitch: React.FC<{
    /** Unique identifier for the toggle */
    id: string,
    /** Display label for the toggle */
    label: string,
    /** Configuration variable name to update */
    variable: string,
    /** Current state of the toggle */
    isChecked: boolean,
    /** Callback when toggle state changes */
    onChange: (id: string, checked: boolean) => void,
    /** Optional description text shown below the toggle */
    description?: string
}> = ({ id, label, variable, isChecked, onChange, description }) => {
    // Fixed toggle implementation
    const handleToggleClick = () => {
        onChange(variable, !isChecked);
    };
    
    return (
        <div style={{ marginBottom: '16px' }}>
            <div 
                style={{ 
                    display: 'flex', 
                    alignItems: 'center',
                    cursor: 'pointer'
                }}
                onClick={handleToggleClick}
            >
                <span 
                    style={{ 
                        marginRight: '8px', 
                        fontWeight: 500,
                        color: '#2c3e50',
                        fontSize: '16px',
                    }}
                >
                    {label}
                </span>
                <div 
                    style={{ 
                        position: 'relative', 
                        width: '40px', 
                        height: '20px',
                    }}
                >
                    <span 
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            backgroundColor: isChecked ? '#2196F3' : '#ccc',
                            transition: 'background-color 0.2s',
                            borderRadius: '10px'
                        }}
                    >
                        <span 
                            style={{
                                position: 'absolute',
                                content: '""',
                                height: '16px',
                                width: '16px',
                                left: isChecked ? '22px' : '2px',
                                bottom: '2px',
                                backgroundColor: 'white',
                                transition: 'left 0.2s',
                                borderRadius: '50%'
                            }}
                        />
                    </span>
                </div>
            </div>
            {description && (
                <div style={{ fontSize: '14px', color: '#7f8c8d', marginTop: '4px', paddingLeft: '4px' }}>
                    {description}
                </div>
            )}
        </div>
    );
};

export const ModelInfoDialog: React.FC<{
    /** Function to handle book deletion from alignment memory */
    handleDeleteBook: (bookId: string) => void,
    /** Model metadata and information to display */
    info: TAlignmentMetaData,
    /** Function to close the dialog */
    onClose: () => void,
    /** Optional callback for configuration changes */
    onConfigChange?: (config: TAlignmentSuggestionsConfig) => void,
    /** Translation function for internationalization */
    translate: (key: string, params?: Record<string, string | number>) => string,
}> = ({handleDeleteBook, info, onClose, onConfigChange, translate}) => {
    const {
        config,
        contextId,
        currentBookAlignmentInfo,
        globalAlignmentBookVerseCounts,
    } = info;

    console.log('ModelInfoDialog - config', config);
    // the lookup engine has no WordMap training, so its training settings are hidden
    const isLookup = config?.engine === 'lookup';
    
    const handleConfigTrainingToggle = (variable: string, checked: boolean) => {
        console.log(`${variable} toggled:`, checked);
        if (config && onConfigChange) {
            onConfigChange({
                ...config,
                [variable]: checked
            });
        }
    };

    /** changes one of the lookup engine's options (config.lookupOptions) */
    const handleLookupOptionChange = (variable: string, value: number) => {
        console.log(`lookupOptions.${variable} changed to ${value}`);
        if (config && onConfigChange) {
            onConfigChange({
                ...config,
                lookupOptions: { ...(config.lookupOptions || {}), [variable]: value },
            });
        }
    };

    const handleConfigTrainingChange = (variable: string, value: number) => {
        console.log(`${variable}  changed to ${value}`);
        if (config && onConfigChange) {
            onConfigChange({
                ...config,
                [variable]: value
            });
        }
    };
    
    const formatTrainingInfo = () => {
 
        let content: React.ReactNode[] = [];

        if (config?.lowMemoryWarning && !isLookup) {
            const warning = translate('suggestions.settings_low_memory_warning', {
              button1: translate("suggestions.auto_update_memory_label"),
              button2: translate("training.auto_training_label"),
            })
            content.push(
                <div key="low-memory-warning" id="low-memory-warning" style={{
                  color: '#e74c3c',
                  fontSize: '18px',
                  fontStyle: 'italic',
                  fontWeight: 'bold'
                }}>
                    {warning}
                </div>
            );
        }

        const bookId_ = contextId?.reference?.bookId;
        if (bookId_) {
            content.push(
                <div key="current-book" id="current-book" style={{marginBottom: '20px'}}>
                    <h3 style={{color: '#2c3e50', marginBottom: '10px', fontSize: '16px'}}>
                        {translate('training.current_book_title', {bookId: bookId_})}
                    </h3>
                </div>
            );
        }

        const sameBook = bookId_ === currentBookAlignmentInfo?.contextId?.reference?.bookId;
        if (sameBook && currentBookAlignmentInfo?.trainingInfo?.alignmentMemoryVerseCounts?.trained) {
            const trained = currentBookAlignmentInfo.trainingInfo.alignmentMemoryVerseCounts.trained;
            content.push(
                <div key="trained" id="trained" style={{marginBottom: '20px'}}>
                    <h4 style={{color: '#34495e', marginBottom: '8px', fontSize: '16px'}}>{translate('training.trained_books_title')}</h4>
                    <div style={{paddingLeft: '16px'}}>
                        {Object.entries(trained.booksCount).map(([bookId, verseCount]) => (
                            <div key={`trained-${bookId}`} id={`trained-${bookId}`} style={{marginBottom: '4px', fontFamily: 'monospace'}}>
                                {translate('training.aligned_verse_count', {bookId, verseCount})}
                            </div>
                        ))}
                    </div>
                </div>
            );
        }

        if (sameBook && currentBookAlignmentInfo?.trainingInfo?.alignmentMemoryVerseCounts?.untrained) {
            const untrained = currentBookAlignmentInfo.trainingInfo.alignmentMemoryVerseCounts.untrained;
            content.push(
                <div key="untrained" id="untrained" style={{marginBottom: '20px'}}>
                    <h4 style={{color: '#34495e', marginBottom: '8px', fontSize: '16px'}}>{translate('training.untrained_books_title')}</h4>
                    <div style={{paddingLeft: '16px'}}>
                        {Object.entries(untrained.booksCount).map(([bookId, verseCount]) => (
                            <div key={`untrained-${bookId}`} id={`untrained-${bookId}`} style={{marginBottom: '4px', fontFamily: 'monospace'}}>
                                {translate('training.aligned_verse_count', {bookId, verseCount})}
                            </div>
                        ))}
                    </div>
                </div>
            );
        }

        if (!sameBook || (content.length === 0 && !currentBookAlignmentInfo)) {
            content.push(
                <div key="no-data" id="no-data" style={{color: '#e74c3c', fontStyle: 'italic'}}>
                    {translate('training.alignment_not_loaded')}
                </div>
            );
        }

        if (globalAlignmentBookVerseCounts) {
            content.push(
                <div key="global" id="global" style={{marginBottom: '20px'}}>
                    <h4 style={{color: '#34495e', marginBottom: '8px', fontSize: '16px'}}>{translate('training.alignments_title')}</h4>
                    <div style={{paddingLeft: '16px'}}>
                        {Object.entries(globalAlignmentBookVerseCounts).map(([bookId, verseCount]) => {
                            const totalVerseCounts = Math.max(verseCount.sourceVerseCount, verseCount.targetVerseCount);
                            const percentAligned = verseCount.percentAligned;
                            return (
                                <div key={`global-${bookId}`} id={`global-${bookId}`} style={{
                                    marginBottom: '4px',
                                    fontFamily: 'monospace',
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    paddingRight: '8px'
                                }}>
                                    <span>
                                        {translate('training.book_alignment_states', {bookId, totalVerseCounts, percentAligned: percentAligned.toFixed(0)})}
                                    </span>
                                    <button
                                        onClick={() => handleDeleteBook(bookId)}
                                        style={{
                                            backgroundColor: '#e74c3c',
                                            color: 'white',
                                            border: 'none',
                                            borderRadius: '4px',
                                            padding: '4px 8px',
                                            fontSize: '12px',
                                            cursor: 'pointer',
                                            marginLeft: '8px',
                                            minWidth: '60px'
                                        }}
                                        onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#c0392b'}
                                        onMouseOut={(e) => e.currentTarget.style.backgroundColor = '#e74c3c'}
                                        title={translate('training.delete_book_hint', {bookId})}
                                    >
                                        {translate('delete')}
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            );
        }

        if (content.length === 0 && !globalAlignmentBookVerseCounts) {
            content.push(
                <div key="no-global" id="no-global" style={{color: '#e74c3c', fontStyle: 'italic'}}>
                    {translate('training.alignment_memory_not_loaded')}
                </div>
            );
        }

        // Fix the parameter list for createToggleSwitch
        function createToggleSwitch(props: {
            id: string;
            label: string;
            variable: string;
            description: string;
        }) {
            const { id, label, variable, description } = props;
            
            return <ToggleSwitch
                id={id}
                label={label}
                variable={variable}
                isChecked={config?.[variable] ?? false}
                onChange={handleConfigTrainingToggle}
                description={description}
            />;
        }

        function createValueInput(props: {
            id: string;
            label: string;
            variable: string;
            description: string;
            min: number;
            max: number;
        }) {
            const { id, label, variable, description, min, max } = props;
            const label_ = `${label} (${min}-${max})`;
            return <IntegerInput
                id={id}
                label={label_}
                variable={variable}
                min={min}
                max={max}
                value={config?.[variable]}
                onChange={handleConfigTrainingChange}
                description={description}
            />;
        }

        function createConfigs() {
            const testament = getTestamentStr(bookId_)
            const bibleId_ = contextId?.bibleId;
                
            const title = translate('training.settings title') + ': ' + bibleId_ + '/' + testament;
            return <div style={{
                marginBottom: '24px',
                padding: '16px',
                backgroundColor: '#f9f9f9',
                borderRadius: '6px',
                border: '1px solid #eee'
            }}>
                <h3 style={{color: '#2c3e50', marginTop: 0, marginBottom: '12px'}}>{title}</h3>

                {!isLookup && createToggleSwitch({
                    id: "autoUpdateTranslationMemory",
                    label: translate('suggestions.auto_update_memory_label'),
                    variable: "doAutoUpdateTranslationMemory",
                    description: translate('suggestions.auto_update_memory_hint')
                })}

                {createToggleSwitch({
                    id: "disableSuggestionsToggle",
                    label: translate('suggestions.disable_suggestions_label'),
                    variable: "disableSuggestions",
                    description: translate('suggestions.disable_suggestions_hint')
                })}

              {createToggleSwitch({
                id: "autoTrainingToggle",
                label: translate('training.auto_training_label'),
                variable: "doAutoTraining",
                description: translate('training.auto_training_hint')
              })}

              {!isLookup && createToggleSwitch({
                    id: "trainOnlyOnCurrentBookToggle",
                    label: translate('training.only_current_label'),
                    variable: "trainOnlyOnCurrentBook",
                    description: translate('training.only_current_hint'),
                })}

                {!isLookup && createToggleSwitch({
                    id: "keepAllAlignmentMemoryToggle",
                    label: translate('training.all_memory_label'),
                    variable: "keepAllAlignmentMemory",
                    description: translate('training.all_memory_hint'),
                })}

                {!isLookup && createValueInput({
                    id: "targetNgramLength",
                    label: translate('training.target_ngram_label'),
                    variable: "targetNgramLength",
                    min: config?.targetNgramMinLength,
                    max: config?.targetNgramMaxLength,
                    description: translate('training.target_ngram_hint')
                })}

                {isLookup && <IntegerInput
                    id="maxSourceGroup"
                    label={`${translate('training.max_source_group_label')} (1-5)`}
                    variable="maxSourceGroup"
                    min={1}
                    max={5}
                    value={(config?.lookupOptions as any)?.maxSourceGroup ?? DEFAULT_LOOKUP_OPTIONS.maxSourceGroup}
                    onChange={handleLookupOptionChange}
                    description={translate('training.max_source_group_hint')}
                />}

                {!isLookup && createValueInput({
                    id: "sourceNgramLength",
                    label: translate('training.source_ngram_label'),
                    variable: "sourceNgramLength",
                    min: config?.sourceNgramMinLength,
                    max: config?.sourceNgramMaxLength,
                    description: translate('training.source_ngram_hint')
                })}

                {!isLookup && createValueInput({
                    id: "train_steps",
                    label: translate('training.training_steps_label'),
                    variable: "train_steps",
                    min: 100,
                    max: 2000,
                    description: translate('training.training_steps_hint')
                })}

                {!isLookup && createValueInput({
                    id: "maxComplexity",
                    label: translate('training.training_max_complexity_label'),
                    variable: "maxComplexity",
                    min: MIN_COMPLEXITY,
                    max: MAX_COMPLEXITY,
                    description: translate('training.training_max_complexity_hint')
                })}

            </div>;
        }

        if (config) { /* Configuration Settings Section */
            content.push(
                createConfigs()
            )
        }

        return content;
    };

    return (
        <DialogOverlay
            onClose={onClose}
        >
            <div style={{maxWidth: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', height: '100%'}}>
                <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '20px',
                    flexShrink: 0
                }}>
                    <h3 style={{margin: 0, color: '#2c3e50', fontSize: '20px'}}>{translate('training.model_info_title')}</h3>
                    <button
                        onClick={onClose}
                        style={{
                            background: 'none',
                            border: 'none',
                            fontSize: '24px',
                            cursor: 'pointer',
                            color: '#7f8c8d',
                            padding: '4px 8px'
                        }}
                        title="Close"
                    >
                        ✕
                    </button>
                </div>
                
                <div style={{
                    fontSize: '14px', 
                    lineHeight: '1.5',
                    flex: 1,
                    overflowY: 'auto',
                    paddingRight: '4px'
                }}>
                    {formatTrainingInfo()}
                </div>
            </div>
        </DialogOverlay>
    );
};

export default ModelInfoDialog;