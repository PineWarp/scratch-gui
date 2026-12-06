const SET_ACTIVE = 'scratch-gui/sprite-multi-select/SET_ACTIVE';
const TOGGLE_ID = 'scratch-gui/sprite-multi-select/TOGGLE_ID';
const SET_IDS = 'scratch-gui/sprite-multi-select/SET_IDS';
const CLEAR = 'scratch-gui/sprite-multi-select/CLEAR';

const initialState = {
    active: false,
    ids: []
};

const reducer = function (state, action) {
    if (typeof state === 'undefined') state = initialState;
    switch (action.type) {
    case SET_ACTIVE:
        return Object.assign({}, state, {
            active: action.active,
            // 退出多选模式时清空选择，避免残留选中态
            ids: action.active ? state.ids : []
        });
    case TOGGLE_ID: {
        const exists = state.ids.includes(action.id);
        return Object.assign({}, state, {
            ids: exists ?
                state.ids.filter(id => id !== action.id) :
                state.ids.concat([action.id])
        });
    }
    case SET_IDS:
        return Object.assign({}, state, {
            ids: action.ids
        });
    case CLEAR:
        return Object.assign({}, state, {
            ids: []
        });
    default:
        return state;
    }
};

const setMultiSelectActive = function (active) {
    return {
        type: SET_ACTIVE,
        active: active
    };
};

const toggleMultiSelectId = function (id) {
    return {
        type: TOGGLE_ID,
        id: id
    };
};

const setMultiSelectIds = function (ids) {
    return {
        type: SET_IDS,
        ids: ids
    };
};

const clearMultiSelect = function () {
    return {
        type: CLEAR
    };
};

export {
    reducer as default,
    initialState as spriteMultiSelectInitialState,
    setMultiSelectActive,
    toggleMultiSelectId,
    setMultiSelectIds,
    clearMultiSelect
};
