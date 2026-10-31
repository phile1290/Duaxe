import React, { useEffect } from 'react';
import { useGameStore } from './store/gameStore';
import { ClassroomGameView } from './components/ClassroomGame/ClassroomGameView';
import { TeacherDashboard } from './components/TeacherDashboard/TeacherDashboard';
import { hydrateStorageFromServer } from './services/classroomStorageService';

export default function App() {
  const { viewMode } = useGameStore();

  useEffect(() => {
    // 1. Khôi phục tức thời từ localStorage (nếu có)
    useGameStore.getState().hydrateFromPersistentStorage();

    // 2. Đồng bộ & khôi phục vĩnh viễn từ máy chủ (kể cả khi người dùng vừa xóa lịch sử duyệt web / xóa cache)
    void hydrateStorageFromServer().then((restored) => {
      if (restored) {
        useGameStore.getState().hydrateFromPersistentStorage();
      }
    });
  }, []);

  return (
    <div className="w-full min-h-screen bg-slate-950 text-slate-100 font-sans antialiased">
      {viewMode === 'classroom' ? <ClassroomGameView /> : <TeacherDashboard />}
    </div>
  );
}
